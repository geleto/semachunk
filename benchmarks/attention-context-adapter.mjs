import assert from 'node:assert/strict';
import {sourceSpans} from '../src/citations.js';

export const searchOptions={limit:5,neighbors:1,distinct:true,documentWeight:0,useContainedSections:false};
export function dot(a,b){let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s;}
export function occurrences(doc,e,ctx,countTokens,texts) {
    if(!e.sides)return [];
    const parts=ctx.doc.chunkPassageParts(doc,e.chunkIndex,1,ctx.doc.passageFits(doc,countTokens)),result=[];
    for(const side of [0,2]) {
        const i=e.chunkIndex+side-1,other=doc.chunks[i];
        if(parts[side]?.text&&!other.sizeLimitExceeded&&!other.tokenLimitExceeded) {
            const key=texts.get(other.embeddingText??other.text);
            assert.notEqual(key,undefined);
            result.push({index:i,key});
        }
    }
    assert.ok(result.length===1||result.length===2);
    assert.equal(result[0].key,e.sides.left);assert.equal(result.at(-1).key,e.sides.right);
    return result.map(n=>({...n,weight:result.length===1?.3:.15}));
}
export async function adapter(ctx,item,countTokens) {
    let embeddings;
    const compiled=await ctx.index.compileIndex([item.doc],()=>{throw new Error('Unexpected uncached compilation');},
        undefined,{countTokens,includeSections:true},e=>{embeddings=e;});
    const vectors=embeddings.map(([,v])=>ctx.index.unit(v,compiled.dimension));
    const texts=new Map(embeddings.map(([text],i)=>[text,i]));
    const entries=compiled.rank(vectors[0],searchOptions,0).map(r=>r.e),byChunk=new Map(entries.map(e=>[e.chunkIndex,e]));
    const contributions=new Map(),boundaries=new Map();
    for(const e of entries) {
        const ns=occurrences(item.doc,e,ctx,countTokens,texts);
        contributions.set(e,ns);
        for(const n of ns) {
            const left=Math.min(e.chunkIndex,n.index),id=item.source.id+':'+left;
            if(!boundaries.has(left)) {
                const a=byChunk.get(left),b=byChunk.get(left+1);
                assert.ok(a&&b);
                boundaries.set(left,{id,source:item.source.id,left,right:left+1,weights:[0,0],
                    cosine:dot(vectors[a.key],vectors[b.key]),reason:'unknown'});
            }
            boundaries.get(left).weights[e.chunkIndex===left?0:1]=n.weight;
            n.boundary=id;
        }
    }
    let prepared;
    function prime(vector) {
        const q=ctx.index.unit(vector,compiled.dimension);
        prepared={q,rows:compiled.rank(q,searchOptions,0),sims:vectors.map(v=>dot(q,v))};
    }
    function wrapper(keep,policy={core:.7,neighbor:.15}) {
        if(!keep)return compiled;
        const mixtures=new Map();
        for(const [e,ns] of contributions) {
            const retained=ns.filter(n=>keep(n.boundary));
            if(retained.length===ns.length)continue;
            if(!retained.length){mixtures.set(e,{core:1,terms:[],norm:1});continue;}
            assert.equal(ns.length,2);assert.equal(retained.length,1);
            const terms=retained.map(n=>({...n,weight:policy.neighbor}));
            let squared=0;
            for(let j=0;j<compiled.dimension;j++) {
                let v=policy.core*vectors[e.key][j];
                for(const n of terms)v+=n.weight*vectors[n.key][j];
                squared+=v*v;
            }
            mixtures.set(e,{core:policy.core,terms,norm:Math.sqrt(squared)||1});
        }
        return {...compiled,rank(q,options,offset) {
            assert.equal(options.documentWeight,0,'The frozen experiment has no document term');
            const reusable=prepared&&options.sectionWeight===undefined&&!options.useContainedSections&&
                q.every((x,i)=>x===prepared.q[i]);
            const rows=reusable?prepared.rows.map(r=>({...r,documentIndex:r.documentIndex+offset})):
                compiled.rank(q,options,offset);
            const sims=reusable?prepared.sims:vectors.map(v=>dot(q,v));
            for(const row of rows) {
                const {e,best}=row,mix=mixtures.get(e);
                if(!mix)continue; // Preserve exact all-keep arithmetic and tie order.
                const old=(.7*sims[e.key]+.15*(sims[e.sides.left]+sims[e.sides.right]))/e.sides.norm;
                const next=(mix.core*sims[e.key]+mix.terms.reduce((s,n)=>s+n.weight*sims[n.key],0))/mix.norm;
                const sectionWeight=options.sectionWeight??.15;
                const scale=(best?.5:1)*(e.sectionKey===undefined?1:1-sectionWeight);
                row.score+=scale*(next-old);
            }
            return rows;
        }};
    }
    return {compiled,entries,contributions,boundaries:[...boundaries.values()],vectors,wrapper,prime};
}

export function sourceGroups(items) {
    const groups=[],collections=new Map();
    for(const item of items) {
        if(item.spec.pool!=='collection')groups.push([item]);
        else {
            if(!collections.has(item.key)){const g=[];collections.set(item.key,g);groups.push(g);}
            collections.get(item.key).push(item);
        }
    }
    return groups;
}
export async function evaluate(ctx,items,fold,countTokens,arms,{parity=false,shared=false,semanticOnly=false,modes=[false,true]}={}) {
    const bySource=new Map(items.map(i=>[i.source.id,i])),seen=new Map(),views=[],windows=[];
    function viewId(hit) {
        const {sourceId:source,passage,chunk}=hit,item=bySource.get(source);
        const raw=sourceSpans(passage),key=JSON.stringify([source,raw,passage.text]);
        if(!seen.has(key)) {
            const ranges=item.canonical(raw),tokens=countTokens(passage.text);
            assert.ok(tokens<=Math.max(item.doc.maxPassageSize,countTokens(chunk.text)));
            assert.ok(ranges.length&&ranges.every(([a,b])=>0<=a&&a<b&&b<=item.source.source.length));
            seen.set(key,views.length);views.push({source,raw,ranges,tokens,text:passage.text});
        }
        return seen.get(key);
    }
    for(const item of items)windows.push({source:item.source.id,views:item.doc.chunks.map((chunk,chunkIndex)=>
        viewId({sourceId:item.source.id,chunk,passage:ctx.api.getChunkPassage(item.doc,chunkIndex)}))});
    const questions=[],groups=shared?[items]:sourceGroups(items);
    for(const group of groups) {
        const wrappers=new Map(Object.entries(arms).map(([name,arm])=>[name,group.map(i=>
            i.adapter.wrapper(typeof arm==='function'||arm===null?arm:arm.keep,arm?.policy))]));
        // All arms have identical text and entry order. A stable proxy lets the
        // production lexical scorer reuse its text index, while still recomputing
        // dense/lexical normalization from every arm's full candidate scores.
        let active;
        const indexes=group.map((item,i)=>({...item.adapter.compiled,rank(q,o,k){
            const rows=active[i].rank(q,o,k);
            return semanticOnly?rows.filter(r=>r.e.chunk.layout==='semantic'):rows;
        }}));
        for(const item of group)for(const {vector,...q} of item.questions) {
            for(const other of group)other.adapter.prime(vector);
            const hits={},hitCores={};
            for(const [name,wrapping] of wrappers)for(const rerank of modes) {
                active=wrapping;
                const options={...searchOptions,rerank,queryText:q.text};
                const found=await ctx.index.searchIndexes(indexes,vector,null,options,countTokens,indexes);
                assert.ok(found.length);
                if(parity&&name==='keep'&&!semanticOnly) {
                    const original=await ctx.api.search(group.map(i=>i.doc),vector,options);
                    assert.equal(found.length,original.length);
                    for(let j=0;j<found.length;j++) {
                        assert.deepEqual([found[j].sourceId,found[j].chunkIndex,found[j].passage],
                            [original[j].sourceId,original[j].chunkIndex,original[j].passage]);
                        assert.ok(Math.abs(found[j].score-original[j].score)<=1e-10);
                    }
                }
                hits[name+'/'+(rerank?'default':'dense')]=found.map(viewId);
                if(!name.startsWith('random'))hitCores[name+'/'+(rerank?'default':'dense')]=found.map(h=>({
                    source:h.sourceId,chunkIndex:h.chunkIndex,
                    ranges:bySource.get(h.sourceId).canonical(sourceSpans(h.chunk))
                }));
            }
            questions.push({...q,source:item.source.id,domain:item.spec.domain,hits,hitCores});
            if(questions.length%200===0)console.log((shared?'shared-':'')+fold,semanticOnly?'semantic':'combined',
                questions.length,'queries;',Object.keys(arms).length,'arms');
        }
    }
    return {scope:shared?'shared-'+fold:fold,semanticOnly,questions,views,windows};
}
