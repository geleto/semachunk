import assert from 'node:assert/strict';
import {adapter as originalAdapter,dot,searchOptions} from './attention-context-adapter.mjs';

export async function prepareAdapter(ctx,item,countTokens,masks,recipes) {
    const base=await originalAdapter(ctx,item,countTokens),windows=new Map(),stats={oversize:0,withoutContext:0};
    const basis=new Map(),own=new Map(item.doc.index.embeddings);
    function retained(e,selector) {
        const ns=base.contributions.get(e);
        return selector==='all'?ns:ns.filter(n=>{
            assert.ok(masks[selector]?.has(n.boundary),'Missing boundary decision');return masks[selector].get(n.boundary);
        });
    }
    for(const recipe of Object.values(recipes))for(const e of base.entries) {
        if(e.chunk.layout!=='semantic'||recipe.alpha===1)continue;
        const key=recipe.method+'/'+recipe.selector;
        if(!basis.has(e))basis.set(e,new Map());
        if(basis.get(e).has(key))continue;
        const ns=retained(e,recipe.selector),original=base.contributions.get(e);
        if(recipe.method==='vector') {
            basis.get(e).set(key,{ns,original});continue;
        }
        let text=recipe.method==='reader'?ctx.api.getChunkPassage(item.doc,e.chunkIndex).text:
            [...ns.map(n=>n.index),e.chunkIndex].sort((a,b)=>a-b).map(i=>item.doc.chunks[i].text).join('\n\n');
        if(text===e.chunk.text||(!ns.length&&recipe.method==='joint')) {
            stats.withoutContext++;basis.get(e).set(key,{core:true});continue;
        }
        if(countTokens(text)>ctx.protocol.embedding.maximumInputTokens) {
            stats.oversize++;basis.get(e).set(key,{core:true,oversize:true});continue;
        }
        const window={text,vector:own.get(text),source:item.source.id,chunk:e.chunkIndex,key};
        if(!windows.has(text))windows.set(text,window);
        basis.get(e).set(key,windows.get(text));
    }
    let prepared,extras=[];
    function finish() {
        extras=[...windows.values()];
        extras.forEach((w,i)=>{assert.ok(w.vector);w.unit=ctx.index.unit(w.vector,base.compiled.dimension);w.extra=i;});
    }
    function prime(vector) {
        const q=ctx.index.unit(vector,base.compiled.dimension);
        prepared={q,rows:base.compiled.rank(q,searchOptions,0),sims:base.vectors.map(v=>dot(q,v)),
            extra:extras.map(w=>dot(q,w.unit))};
    }
    function wrapper(recipe) {
        if(recipe.method==='vector'&&recipe.selector==='all'&&recipe.alpha===.7)return base.compiled;
        const mixes=new Map();
        for(const e of base.entries) {
            if(e.chunk.layout!=='semantic')continue;
            const b=basis.get(e)?.get(recipe.method+'/'+recipe.selector),c=base.vectors[e.key],a=recipe.alpha;
            // A gate that retained every original neighbour must preserve the
            // production arithmetic exactly at 70/30, including score ties.
            if(recipe.method==='vector'&&a===.7&&b?.ns?.length===b?.original?.length)continue;
            if(a===1||b?.core||!b||(recipe.method==='vector'&&!b.ns.length)) {
                if(e.sides)mixes.set(e,{core:true});
                continue;
            }
            let terms,vec;
            if(recipe.method==='vector') {
                const divisor=recipe.policy==='remove'?b.original.length:b.ns.length;
                terms=b.ns.map(n=>({key:n.key,weight:(1-a)/divisor}));
                vec=Float64Array.from(c,(x,i)=>a*x+terms.reduce((s,n)=>s+n.weight*base.vectors[n.key][i],0));
            }else vec=Float64Array.from(c,(x,i)=>a*x+(1-a)*b.unit[i]);
            const norm=Math.sqrt(dot(vec,vec));
            mixes.set(e,norm>1e-12?{alpha:a,terms,extra:b.extra,norm}:{core:true});
        }
        return {...base.compiled,rank(q,options,offset) {
            assert.equal(options.documentWeight,0);assert.ok(prepared&&q.every((x,i)=>x===prepared.q[i]));
            assert.equal(options.sectionWeight,undefined);assert.ok(!options.useContainedSections);
            const rows=prepared.rows.map(r=>({...r,documentIndex:r.documentIndex+offset}));
            for(const row of rows) {
                const {e,best}=row,m=mixes.get(e);if(!m)continue;
                const old=e.sides?(.7*prepared.sims[e.key]+.15*(prepared.sims[e.sides.left]+prepared.sims[e.sides.right]))/e.sides.norm:prepared.sims[e.key];
                const next=m.core?prepared.sims[e.key]:(m.alpha*prepared.sims[e.key]+(m.terms?
                    m.terms.reduce((s,t)=>s+t.weight*prepared.sims[t.key],0):(1-m.alpha)*prepared.extra[m.extra]))/m.norm;
                row.score+=(best?.5:1)*(e.sectionKey===undefined?1:.85)*(next-old);
            }
            return rows;
        }};
    }
    return {...base,windows,stats,finish,prime,wrapper};
}
