import assert from 'node:assert/strict';
import {sourceSpans} from '../src/citations.js';
import {dot,searchOptions,sourceGroups} from './attention-context-adapter.mjs';

const spanSize=spans=>spans.reduce((s,[a,b])=>s+b-a,0);
export async function prepareSearch(ctx,item,countTokens) {
    const inputs=[...item.windows.windows.values()];
    inputs.forEach((w,i)=>{
        assert.ok(w.vector);w.unit=ctx.index.unit(w.vector,1536);w.position=i;
    });
    const baseline=await ctx.index.compileIndex([item.doc],()=>{throw new Error('Missing frozen structural vector');},
        undefined,{countTokens,includeSections:true});
    assert.equal(baseline.dimension,1536);
    const first=ctx.index.unit(item.doc.index.embeddings[0][1],1536);
    for(const {e} of baseline.rank(first,searchOptions,0))if(e.chunk.layout==='blocks') {
        const view=ctx.api.getChunkPassage(item.doc,e.chunkIndex),spans=sourceSpans(view);
        e.passages[0]={view,spans,length:spanSize(spans)};
    }
    const entries={};
    for(const [arm,windows] of Object.entries(item.windows.arms)) {
        const chunks=windows.map(w=>({...w,layout:'semantic',nodeIds:[],parentId:0}));
        const doc={...item.doc,chunks,index:undefined};
        entries[arm]=chunks.map((chunk,chunkIndex)=>{
            const spans=sourceSpans(chunk),view={text:chunk.text,citations:chunk.citations,sourceId:item.source.id};
            return {doc,chunk,chunkIndex,position:chunk.embedding.position,
                passages:[{view,spans,length:spanSize(spans)}]};
        });
    }
    let prepared;
    function prime(vector) {
        const q=ctx.index.unit(vector,1536);
        prepared={q,sims:inputs.map(w=>dot(q,w.unit)),
            structural:baseline.rank(q,searchOptions,0).filter(r=>r.e.chunk.layout==='blocks')};
    }
    function index(arm,combined) {
        return {dimension:1536,stats:{chunks:entries[arm].length+(combined?item.doc.chunks.filter(c=>c.layout==='blocks').length:0)},
            rank(q,options,offset) {
                assert.ok(prepared&&q.every((x,i)=>x===prepared.q[i]));
                assert.equal(options.neighbors,0);assert.equal(options.documentWeight,0);
                const rows=entries[arm].map(e=>({e,score:prepared.sims[e.position],documentIndex:offset}));
                if(combined)rows.push(...prepared.structural.map(r=>({...r,documentIndex:offset})));
                return rows;
            }};
    }
    return {prime,index};
}
export async function evaluate(ctx,items,fold,tokenizer) {
    const bySource=new Map(items.map(i=>[i.source.id,i])),views=[],seen=new Map();
    function viewId(hit) {
        const view=hit.passage,raw=sourceSpans(view),source=hit.sourceId,key=JSON.stringify([source,raw,view.text]);
        if(!seen.has(key)) {
            const ranges=bySource.get(source).canonical(raw),tokens=tokenizer.countTokens(view.text);
            assert.ok(ranges.length&&ranges.every(([a,b])=>a>=0&&b>a&&b<=bySource.get(source).source.source.length));
            seen.set(key,views.length);views.push({source,raw,ranges,tokens,text:view.text});
        }
        return seen.get(key);
    }
    const windows=[];
    for(const item of items)for(const [arm,ws] of Object.entries(item.windows.arms))
        windows.push({source:item.source.id,arm,views:ws.map(w=>viewId({sourceId:item.source.id,passage:w}))});
    const runs=[];
    for(const combined of [false,true]) {
        const questions=[];
        for(const group of sourceGroups(items)) {
            const indexes=Object.fromEntries(ctx.protocol.arms.map(arm=>[arm,group.map(i=>i.search.index(arm,combined))]));
            for(const item of group)for(const {vector,...q} of item.questions) {
                for(const other of group)other.search.prime(vector);
                const hits={},scores={};
                for(const arm of ctx.protocol.arms)for(const rerank of [false,true]) {
                    const ix=indexes[arm],options={...searchOptions,neighbors:0,rerank,queryText:q.text};
                    const found=await ctx.index.searchIndexes(ix,vector,null,options,tokenizer.countTokens,ix);
                    assert.ok(found.length);
                    for(const h of found)if(h.chunk.layout==='semantic') {
                        assert.equal(h.passage.text,h.chunk.embedding.text,'Embedded and returned window differ');
                        assert.deepEqual(sourceSpans(h.passage),sourceSpans(h.chunk));
                    }
                    const key=arm+'/'+(rerank?'default':'dense');
                    hits[key]=found.map(viewId);scores[key]=found.map(h=>h.score);
                }
                questions.push({...q,source:item.source.id,domain:item.spec.domain,hits,scores});
                if(questions.length%200===0)console.log(fold,combined?'combined':'windows',questions.length,'queries');
            }
        }
        runs.push({scope:fold,composition:combined?'combined':'windows',questions,views,windows});
    }
    return runs;
}
