import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {recipes} from './context-reweight-common.mjs';
import {prepareAdapter} from './context-reweight-adapter.mjs';
import {context} from './context-reweight-common.mjs';
import {adapter as originalAdapter,dot,searchOptions} from './attention-context-adapter.mjs';

test('bounded grid includes current, core, every requested joint weight, and single-survivor policies',async()=>{
    const protocol=JSON.parse(await readFile(new URL('context-reweight-protocol.json',import.meta.url)));
    const arms=recipes(protocol);
    assert.equal(Object.keys(arms).length,100);
    assert.equal(arms.keep.alpha,.7);assert.equal(arms.core.alpha,1);
    for(const alpha of [0,.3,.5,.7,.9])assert.ok(Object.values(arms).some(r=>
        r.method==='joint'&&r.selector==='all'&&r.alpha===alpha));
    for(const policy of ['remove','redistribute'])assert.ok(Object.values(arms).some(r=>
        r.method==='vector'&&r.selector==='attention-d50'&&r.alpha===.5&&r.policy===policy));
    assert.equal(typeof prepareAdapter,'function');
});

test('every global blend agrees with independently assembled vectors, including one retained neighbour',async()=>{
    const ctx=await context(),raw='Repeat.\n\nRepeat.\n\nDifferent.';
    const doc=await ctx.api.chunk(raw,{strategy:'semantic',index:true,sourceId:'fixture',
        maxChunkSize:8,maxPassageSize:200,embedBatch:async texts=>texts.map(t=>t.includes('Different')?[0,1,.1]:[1,0,.1])});
    const item={doc,source:{id:'fixture'}},original=await originalAdapter(ctx,item);
    const ids=original.boundaries.map(b=>b.id),q=ctx.index.unit([.3,.8,.2],3);
    for(let bits=0;bits<1<<ids.length;bits++) {
        const mask=new Map(ids.map((id,i)=>[id,!!(bits&(1<<i))]));
        const arms={};
        for(const method of ['vector','joint','reader'])for(const alpha of [0,.3,.5,.7,.9,1])
            for(const policy of method==='vector'?['remove','redistribute']:['redistribute'])
                arms[[method,alpha,policy].join('/') ]={method,alpha,policy,selector:'test'};
        const a=await prepareAdapter(ctx,item,s=>s.length,{test:mask},arms);
        for(const w of a.windows.values())w.vector=[.2,.3,.9];
        a.finish();a.prime(q);
        for(const recipe of Object.values(arms))for(const {e,best,score} of a.wrapper(recipe).rank(q,searchOptions,0)) {
            const original=a.contributions.get(e),ns=original.filter(n=>mask.get(n.boundary));
            let v=a.vectors[e.key],context;
            if(recipe.method==='vector'&&ns.length)context=Array.from(v,(_,j)=>
                ns.reduce((s,n)=>s+a.vectors[n.key][j],0)/(recipe.policy==='remove'?original.length:ns.length));
            if(recipe.method!=='vector') {
                const text=recipe.method==='reader'?ctx.api.getChunkPassage(doc,e.chunkIndex).text:
                    [...ns.map(n=>n.index),e.chunkIndex].sort((a,b)=>a-b).map(i=>doc.chunks[i].text).join('\n\n');
                if(text!==e.chunk.text&&text.length<=ctx.protocol.embedding.maximumInputTokens)
                    context=ctx.index.unit([.2,.3,.9],3);
            }
            if(e.chunk.layout==='semantic'&&context)v=ctx.index.unit(Array.from(v,(x,j)=>recipe.alpha*x+(1-recipe.alpha)*context[j]),3);
            const center=dot(q,v),base=best?.5*(center+dot(q,a.vectors[best.key])):center;
            const expected=.85*base+.15*(e.sectionKey===undefined?base:dot(q,a.vectors[e.sectionKey]));
            assert.ok(Math.abs(score-expected)<1e-12,JSON.stringify({bits,recipe,chunk:e.chunkIndex,score,expected}));
        }
        if(bits===(1<<ids.length)-1)for(const policy of ['remove','redistribute']) {
            const result=a.wrapper({method:'vector',selector:'test',alpha:.7,policy}).rank(q,searchOptions,0);
            assert.deepEqual(result,a.compiled.rank(q,searchOptions,0));
        }
    }
});

test('joint cancellation and oversized extended inputs fall back to the original core',async()=>{
    const ctx=await context();
    const doc=await ctx.api.chunk('Repeat.\n\nRepeat.\n\nDifferent.',{strategy:'semantic',index:true,sourceId:'fixture',
        maxChunkSize:8,maxPassageSize:200,embedBatch:async texts=>texts.map(t=>t.includes('Different')?[0,1,.1]:[1,0,.1])});
    const recipe={method:'joint',selector:'all',alpha:.5,policy:'redistribute'};
    const core={method:'vector',selector:'all',alpha:1,policy:'redistribute'};
    const q=ctx.index.unit([.3,.8,.2],3);
    const a=await prepareAdapter(ctx,{doc,source:{id:'fixture'}},s=>s.length,{}, {joint:recipe});
    assert.ok(a.windows.size);
    for(const w of a.windows.values()) {
        const entry=a.entries.find(e=>e.chunkIndex===w.chunk);
        w.vector=Array.from(a.vectors[entry.key],x=>-x);
    }
    a.finish();a.prime(q);
    assert.deepEqual(a.wrapper(recipe).rank(q,searchOptions,0),a.wrapper(core).rank(q,searchOptions,0));
    const small={...ctx,protocol:{...ctx.protocol,embedding:{...ctx.protocol.embedding,maximumInputTokens:15}}};
    const b=await prepareAdapter(small,{doc,source:{id:'fixture'}},s=>s.length,{}, {joint:recipe});
    assert.ok(b.stats.oversize);assert.equal(b.windows.size,0);
    b.finish();b.prime(q);
    assert.deepEqual(b.wrapper(recipe).rank(q,searchOptions,0),b.wrapper(core).rank(q,searchOptions,0));
});
