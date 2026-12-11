import assert from 'node:assert/strict';
import test from 'node:test';
import {literal,sourceSpans,sliceView,joinViews} from '../src/citations.js';
import {openTokenizer} from './encoder.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';
import {context,candidates,finalists,rateThreshold} from './preview-prune-common.mjs';
import {locateCore,preparePreviews,selectUnits,retainedView,buildArms} from './preview-prune-geometry.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';

test('core location uses source identity when identical text occurs twice',()=>{
    const text='Repeated sentence. Other context. Repeated sentence.',view=literal(text);
    const start=text.lastIndexOf('Repeated'),core=sliceView(view,start,text.length);
    assert.deepEqual(locateCore(view,core),{start,end:text.length});
});
test('whole-unit removal preserves the exact core, nonlinear citations and all-keep identity',()=>{
    const before=literal('Before. ',0),core={text:'A & B.',citations:[
        {start:8,end:10,outputStart:0,outputEnd:2},{start:10,end:15,outputStart:2,outputEnd:3},
        {start:15,end:18,outputStart:3,outputEnd:6}]},after=literal(' After.',18);
    const view=joinViews([before,core,after]),p={view,core,units:[
        {key:'s0',start:0,end:7,outside:true},{key:'s1',start:15,end:21,outside:true}]};
    assert.equal(retainedView(p,new Set(['s0','s1']),s=>s.length),view);
    const out=retainedView(p,new Set(),s=>s.length);
    assert.equal(out.text,core.text);assert.deepEqual(out.citations,core.citations);
});
test('global score thresholds allow all or none, keep ties and impose no retention quota',()=>{
    const units=[10,20,30,40].map((cost,i)=>({key:'s'+i,start:i,cost,attention:4-i,cosine:i}));
    const p={source:'fixture',coreIndex:1,units,contextCost:100,reason:null};
    assert.deepEqual([...selectUnits(p,{method:'attention',threshold:2})],['s0','s1','s2']);
    assert.deepEqual([...selectUnits(p,{method:'cosine',threshold:2})],['s2','s3']);
    assert.equal(selectUnits(p,{method:'attention',threshold:5}).size,0);
    assert.equal(selectUnits(p,{method:'attention',threshold:1}).size,4);
    const expensive={...p,contextCost:10000,units:units.map(u=>({...u,cost:u.cost*100}))};
    assert.deepEqual(selectUnits(expensive,{method:'attention',threshold:2}),selectUnits(p,{method:'attention',threshold:2}));
    const tied={...p,units:units.map(u=>({...u,attention:2}))};
    assert.equal(selectUnits(tied,{method:'attention',threshold:2}).size,4);
    const random={method:'random',probability:.5,seed:7};
    assert.deepEqual(selectUnits(p,random),selectUnits(p,random));
    assert.equal(selectUnits(p,{...random,probability:0}).size,0);
    assert.equal(selectUnits(p,{...random,probability:1}).size,4);
    const calibrated=rateThreshold(units,'cosine',.7);
    assert.equal(calibrated.threshold,2);assert.equal(calibrated.fraction,.7);
    assert.deepEqual([...selectUnits({...p,reason:'selector-overflow'},{method:'drop'})],units.map(u=>u.key));
});
test('pruning preserves core-owned leading whitespace and Markdown hard-break spaces',()=>{
    const view=literal('Before.\n\n  Yes they do.  \n\nAfter.'),start=view.text.indexOf('  Yes'),end=view.text.indexOf('\n\nAfter');
    const core=sliceView(view,start,end),p={view,core,units:[
        {key:'s0',start:0,end:7,outside:true},
        {key:'s1',start:end+2,end:view.text.length,outside:true}]};
    const result=retainedView(p,new Set(),s=>s.length);
    assert.equal(result.text,core.text);assert.deepEqual(result.citations,core.citations);
});
test('real preview token membership, protected core, fallback and all-keep retrieval parity',async()=>{
    const ctx=await context(),tokenizer=openTokenizer(),selector=await selectorTokenizer(ctx.protocol);
    try{
        const vector=text=>{const v=new Float32Array(1536);v[text.includes('Alpha')?0:1]=1;return v;};
        const raw=('Alpha explains a first subject. Beta describes a different subject. Gamma gives useful details.\n\n').repeat(5);
        const doc=await ctx.api.chunk(raw,{strategy:'semantic',index:true,sourceId:'fixture',embedBatch:async ts=>ts.map(vector),
            similarityThreshold:.99,maxChunkSize:12,maxPassageSize:120,sizeUnit:'tokens',countTokens:tokenizer.countTokens});
        const item={key:'fixture',source:{id:'fixture',source:raw},doc,canonical:x=>x,
            spec:{domain:'fixture',pool:'individual'},questions:[{id:'q',text:'Alpha',vector:vector('Alpha'),references:[[[0,5]]]}]};
        item.previews=preparePreviews(ctx,item,tokenizer,selector);assert.ok(item.previews.some(p=>!p.reason));
        for(const p of item.previews) {
            assert.deepEqual(p.window.ids,selector.tokenizer.encode(p.view.text,{add_special_tokens:true}));
            for(const u of p.units){u.attention=1;u.cosine=.5;}
            if(!p.reason) {
                const out=retainedView(p,new Set(),tokenizer.countTokens);
                assert.ok(out.text.includes(p.core.text));locateCore(out,p.core);
                assert.ok(sourceSpans(out).every(([a,b])=>a>=0&&b<=raw.length));
            }
        }
        const recipes={unpruned:{method:'unpruned'},identical:{method:'attention',threshold:1}};
        item.windows=buildArms(item,recipes,tokenizer);
        for(const w of item.windows.windows.values())w.vector=vector(w.text);
        const active={...ctx,protocol:{...ctx.protocol,arms:Object.keys(recipes)}};
        item.search=await prepareSearch(active,item,tokenizer.countTokens);
        for(const run of await evaluate(active,[item],'development',tokenizer))for(const mode of ['dense','default']) {
            assert.deepEqual(run.questions[0].hits['unpruned/'+mode],run.questions[0].hits['identical/'+mode]);
            assert.deepEqual(run.questions[0].scores['unpruned/'+mode],run.questions[0].scores['identical/'+mode]);
        }
        const small={...ctx,protocol:{...ctx.protocol,selector:{...ctx.protocol.selector,maxTokens:8}}};
        assert.ok(preparePreviews(small,item,tokenizer,selector).filter(p=>p.units.length).every(p=>p.reason==='selector-overflow'));
        assert.equal(Object.keys(candidates(ctx.protocol)).length,9);
        const final=finalists(ctx.protocol,{attention:'attention-t1',cosine:'cosine-t0p5',comparator:'unpruned',threshold:1},item.previews);
        assert.ok(final['cosine-rate']);assert.equal(Object.keys(final).filter(n=>n.startsWith('random-')).length,20);
    }finally{tokenizer.close();}
});
