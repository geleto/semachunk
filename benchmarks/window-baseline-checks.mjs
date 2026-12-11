import assert from 'node:assert/strict';
import test from 'node:test';
import {literal,sourceSpans} from '../src/citations.js';
import {openTokenizer} from './encoder.mjs';
import {context} from './window-baseline-common.mjs';
import {tokenWindow,buildGeometry,scopeRuns} from './window-baseline-geometry.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';
import {dot} from './attention-context-adapter.mjs';

test('token windows preserve Unicode and citations while enforcing the actual re-tokenized budget',()=>{
    const tokenizer=openTokenizer();
    try{
        const text=('Cafe \u{1F9EA} \u{1F4A1} \u00E9lan \u6C34 Arabic: \u0639\u0631\u0628\u064A. ').repeat(30),view=literal(text);
        const offsets=tokenizer.offsets(text);
        for(let start=0;start<offsets.length;start+=7) {
            const w=tokenWindow(view,offsets,start,31,tokenizer.countTokens);assert.ok(w);
            assert.ok(tokenizer.countTokens(w.text)<=31);
            for(const r of w.citations)assert.equal(text.slice(r.start,r.end),w.text.slice(r.outputStart,r.outputEnd));
            assert.equal(Buffer.from(w.text).toString('utf8'),w.text);
        }
    }finally{tokenizer.close();}
});
test('ordinary windows obey authored scope boundaries and deduplicate source occurrences',async()=>{
    const ctx=await context(),tokenizer=openTokenizer();
    try{
        const raw='# A\n\n'+('First short sentence. Different second line.\n\n').repeat(20)+'# B\n\n'+
            ('A separate section. Another sentence.\n\n').repeat(20);
        const embedBatch=async texts=>texts.map(t=>t.includes('Different')?[1,0]:[0,1]);
        const doc=await ctx.api.chunk(raw,{format:'markdown',strategy:'semantic',index:true,embedBatch,
            similarityThreshold:.99,maxChunkSize:25,sizeUnit:'tokens',countTokens:tokenizer.countTokens,maxPassageSize:64});
        const small={...ctx,protocol:{...ctx.protocol,windowTokens:64,strideTokens:32}};
        const item={doc,source:{id:'fixture'},canonical:x=>x},g=buildGeometry(small,item,tokenizer);
        assert.deepEqual(ctx.protocol.arms,['semantic','stride256']);
        assert.deepEqual(Object.keys(g.arms),ctx.protocol.arms);
        assert.ok(g.arms.semantic.length);assert.ok(g.arms.stride256.length);
        const runs=scopeRuns(doc);
        for(const w of g.arms.stride256) {
            assert.ok(w.tokens<=64);
            const spans=sourceSpans(w);assert.ok(runs.some(r=>spans[0][0]>=r.start&&spans.at(-1)[1]<=r.end));
            assert.ok(!(w.text.includes('First short')&&w.text.includes('separate section')));
        }
        for(const arm of Object.values(g.arms))assert.equal(new Set(arm.map(w=>JSON.stringify(sourceSpans(w)))).size,arm.length);
    }finally{tokenizer.close();}
});

test('identical windows give identical dense and reranked results in both compositions; dense score is full-window cosine',async()=>{
    const ctx=await context(),tokenizer=openTokenizer();
    try{
        const vector=text=>{
            const v=new Float32Array(1536);v[0]=text.includes('Alpha')?1:.2;v[1]=text.includes('Beta')?.8:.1;return v;
        };
        const raw=('Alpha explains the first subject. Beta describes another subject.\n\n').repeat(8);
        const doc=await ctx.api.chunk(raw,{strategy:'semantic',index:true,sourceId:'fixture',embedBatch:async ts=>ts.map(vector),
            similarityThreshold:.99,maxChunkSize:12,maxPassageSize:32,sizeUnit:'tokens',countTokens:tokenizer.countTokens});
        const small={...ctx,protocol:{...ctx.protocol,windowTokens:32,strideTokens:16}};
        const q=vector('Alpha'),item={key:'fixture',source:{id:'fixture',source:raw},doc,canonical:x=>x,
            spec:{domain:'fixture',pool:'individual'},questions:[{id:'q',text:'Alpha',vector:q,ranges:[[0,5]]}]};
        item.windows=buildGeometry(small,item,tokenizer);
        item.windows.arms.stride256=item.windows.arms.semantic;
        for(const w of item.windows.windows.values())w.vector=vector(w.text);
        item.search=await prepareSearch(small,item,tokenizer.countTokens);
        const runs=await evaluate(small,[item],'development',tokenizer);
        for(const run of runs)for(const mode of ['dense','default']) {
            assert.deepEqual(run.questions[0].hits['semantic/'+mode],run.questions[0].hits['stride256/'+mode]);
            assert.deepEqual(run.questions[0].scores['semantic/'+mode],run.questions[0].scores['stride256/'+mode]);
        }
        const pure=runs[0],row=pure.questions[0],uq=ctx.index.unit(q,1536);
        for(const arm of ctx.protocol.arms) {
            const expected=Math.max(...item.windows.arms[arm].map(w=>dot(uq,ctx.index.unit(w.embedding.vector,1536))));
            assert.ok(Math.abs(expected-row.scores[arm+'/dense'][0])<1e-12);
            for(const id of row.hits[arm+'/dense'])assert.ok(item.windows.arms[arm].some(w=>w.text===pure.views[id].text));
        }
    }finally{tokenizer.close();}
});
