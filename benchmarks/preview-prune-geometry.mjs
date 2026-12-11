import assert from 'node:assert/strict';
import {sourceSpans,sliceView,joinViews,covers} from '../src/citations.js';
import {unitCover} from './attention-context-units.mjs';
import {hash} from './preview-prune-common.mjs';

export function locateCore(preview,core) {
    const key=JSON.stringify(sourceSpans(core)),found=[];
    for(let at=preview.text.indexOf(core.text);at>=0;at=preview.text.indexOf(core.text,at+1))
        if(JSON.stringify(sourceSpans(sliceView(preview,at,at+core.text.length)))===key)found.push(at);
    assert.equal(found.length,1,'Core must appear verbatim at its original source occurrence');
    return {start:found[0],end:found[0]+core.text.length};
}
export function describePreview(ctx,item,coreIndex,tokenizer,selector) {
    const core=item.doc.chunks[coreIndex],view=ctx.api.getChunkPassage(item.doc,coreIndex);
    const coreRange=locateCore(view,core),cover=unitCover(item.doc,view);
    const units=cover.units.map((u,i)=>({...u,key:'s'+i,text:view.text.slice(u.start,u.end),
        cost:tokenizer.countTokens(view.text.slice(u.start,u.end)),
        outside:u.end<=coreRange.start||u.start>=coreRange.end}));
    const cuts=[...new Set([0,view.text.length,coreRange.start,coreRange.end,...units.flatMap(u=>[u.start,u.end])])].sort((a,b)=>a-b);
    const slices=[];
    for(let i=1;i<cuts.length;i++) {
        const start=cuts[i-1],end=cuts[i],u=units.find(u=>u.start<=start&&end<=u.end);
        const inCore=coreRange.start<=start&&end<=coreRange.end;
        slices.push({text:view.text.slice(start,end),unit:inCore?'c'+(u?.id??'gap'):u?.outside?u.key:undefined});
    }
    const window=selector.assemble(slices,ctx.protocol.selector.maxTokens);
    const coreUnits=Object.keys(window.groups).filter(k=>k.startsWith('c'));
    const removable=units.filter(u=>u.outside&&window.groups[u.key]?.length&&u.cost>0);
    const reason=!removable.length?'no-removable-context':!window.fits?'selector-overflow':!coreUnits.length?'unscorable-core':null;
    const own=new Map(item.doc.index.embeddings);
    const contextCost=removable.reduce((s,u)=>s+u.cost,0);
    return {source:item.source.id,coreIndex,core,view,coreRange,window,coreUnits,units:removable,
        reason,contextCost,coreVector:own.get(core.text),tokens:tokenizer.countTokens(view.text),
        inputHash:hash(JSON.stringify([view.text,view.citations,coreRange,window.ids,window.groups,removable.map(u=>[u.key,u.start,u.end])]))};
}
export function preparePreviews(ctx,item,tokenizer,selector) {
    const seen=new Set(),previews=[];
    for(let i=0;i<item.doc.chunks.length;i++) {
        if(item.doc.chunks[i].layout!=='semantic')continue;
        const view=ctx.api.getChunkPassage(item.doc,i),key=JSON.stringify(sourceSpans(view));
        if(seen.has(key))continue;seen.add(key);
        previews.push(describePreview(ctx,item,i,tokenizer,selector));
    }
    previews.sort((a,b)=>{
        const x=sourceSpans(a.view),y=sourceSpans(b.view);return x[0][0]-y[0][0]||x.at(-1)[1]-y.at(-1)[1];
    });
    return previews;
}
export function retainedView(preview,kept,countTokens) {
    const dropped=preview.units.filter(u=>!kept.has(u.key));
    if(!dropped.length)return preview.view;
    const pieces=[];let at=0;
    for(const u of dropped) {
        assert.ok(u.outside);pieces.push(sliceView(preview.view,at,u.start));at=u.end;
    }
    pieces.push(sliceView(preview.view,at,preview.view.text.length));
    const joined=joinViews(pieces),coreRange=locateCore(joined,preview.core);
    // Markdown hard-break spaces and any other core-owned whitespace are part of the core.
    const start=Math.min(joined.text.length-joined.text.trimStart().length,coreRange.start);
    const end=Math.max(joined.text.trimEnd().length,coreRange.end);
    const result=sliceView(joined,start,end);
    locateCore(result,preview.core);
    assert.ok(covers(sourceSpans(preview.view),sourceSpans(result)));
    assert.ok(covers(sourceSpans(result),sourceSpans(preview.core)));
    assert.ok(countTokens(result.text)<=512,'Pruned preview exceeds the embedding window budget');
    return result;
}
export function selectUnits(preview,recipe) {
    if(preview.reason||recipe.method==='unpruned')return new Set(preview.units.map(u=>u.key));
    if(recipe.method==='drop')return new Set();
    if(recipe.method==='random') {
        assert.ok(recipe.probability>=0&&recipe.probability<=1);
        return new Set(preview.units.filter(u=>parseInt(hash(JSON.stringify(
            [recipe.seed,preview.source,preview.coreIndex,u.key])).slice(0,12),16)/2**48<recipe.probability).map(u=>u.key));
    }
    assert.ok(Number.isFinite(recipe.threshold));
    assert.ok(preview.units.every(u=>Number.isFinite(u[recipe.method])));
    return new Set(preview.units.filter(u=>u[recipe.method]>=recipe.threshold).map(u=>u.key));
}
export function buildArms(item,recipes,tokenizer) {
    const own=new Map(item.doc.index.embeddings),windows=new Map(),arms={},retention={};
    for(const [name,recipe] of Object.entries(recipes)) {
        const seen=new Set(),ws=[],rows=[];
        for(const p of item.previews) {
            const kept=selectUnits(p,recipe),view=retainedView(p,kept,tokenizer.countTokens);
            rows.push({coreIndex:p.coreIndex,eligible:!p.reason,reason:p.reason,available:p.contextCost,
                retained:p.units.filter(u=>kept.has(u.key)).reduce((s,u)=>s+u.cost,0),
                kept:[...kept].sort(),tokens:tokenizer.countTokens(view.text)});
            const key=JSON.stringify(sourceSpans(view));if(seen.has(key))continue;seen.add(key);
            if(!windows.has(view.text))windows.set(view.text,{text:view.text,vector:own.get(view.text),source:item.source.id,chunk:p.coreIndex,key:name});
            ws.push({...view,coreIndex:p.coreIndex,tokens:tokenizer.countTokens(view.text),input:hash(view.text),
                embedding:windows.get(view.text),ranges:item.canonical(sourceSpans(view))});
        }
        arms[name]=ws;retention[name]=rows;
    }
    return {arms,windows,retention};
}
