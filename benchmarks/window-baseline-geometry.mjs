import assert from 'node:assert/strict';
import {sourceSpans,joinViews,sliceView} from '../src/citations.js';
import {hash} from './window-baseline-common.mjs';

export function trim(view) {
    const start=view.text.length-view.text.trimStart().length;
    return sliceView(view,start,start+view.text.trim().length);
}
// Same authored-scope ownership sweep as the production reader.
export function scopeRuns(doc) {
    const events=[];
    for(const node of doc.nodes) {
        if(node.retrievalOnly||!['section','article','record'].includes(node.type)&&!node.record)continue;
        const spans=sourceSpans(node);if(!spans.length)continue;
        events.push([spans[0][0],node.id,1],[spans.at(-1)[1],node.id,0]);
    }
    events.sort((a,b)=>a[0]-b[0]||a[2]-b[2]||a[1]-b[1]);
    const active=new Set(),runs=[];let start=-Infinity,owner=0;
    for(const [position,id,opening] of events) {
        if(position>start)runs.push({start,end:position,owner});
        if(opening)active.add(id);else active.delete(id);
        owner=0;for(const id of active)owner=Math.max(owner,id);
        start=position;
    }
    runs.push({start,end:Infinity,owner});return runs;
}
export function clip(view,lo,hi) {
    const pieces=[];
    for(const r of view.citations) {
        const a=Math.max(lo,r.start),b=Math.min(hi,r.end);if(a>=b)continue;
        const linear=r.end-r.start===r.outputEnd-r.outputStart;
        const start=linear?r.outputStart+a-r.start:r.outputStart;
        const end=linear?r.outputEnd-(r.end-b):r.outputEnd,last=pieces.at(-1);
        if(last&&start>=last[1]&&!/\S/u.test(view.text.slice(last[1],start)))last[1]=end;
        else if(!last||start>=last[1])pieces.push([start,end]);
    }
    return trim(joinViews(pieces.map(([a,b])=>sliceView(view,a,b)),'\n\n'));
}
export function tokenWindow(view,offsets,start,budget,countTokens) {
    assert.ok(offsets.length);
    start=Math.min(Math.max(0,start),offsets.length-1);
    const from=offsets[start][0];
    let end=Math.min(offsets.length,start+budget),result;
    while(end>start) {
        const to=offsets[end-1][2];
        result=trim(sliceView(view,from,Math.max(from,to)));
        if(result.text&&countTokens(result.text)<=budget)return {...result,startToken:start,endToken:end};
        end--;
    }
    // Only possible for a token ending inside a code point at a tiny test budget.
    return null;
}
function unique(windows) {
    const seen=new Set();
    return windows.filter(w=>{const key=JSON.stringify(sourceSpans(w));if(seen.has(key))return false;seen.add(key);return true;});
}
export function buildGeometry(ctx,item,tokenizer) {
    const budget=ctx.protocol.windowTokens,doc=item.doc;
    const regions=scopeRuns(doc).map((scope,id)=>({...scope,id,view:clip(doc.nodes[0],scope.start,scope.end)}))
        .filter(r=>r.view.text);
    const semantic=unique(doc.chunks.flatMap((c,i)=>c.layout==='semantic'?[{
        ...ctx.api.getChunkPassage(doc,i),coreIndex:i,method:'semantic'
    }]:[]));
    const exceptions=[];
    for(const w of semantic) {
        w.tokens=tokenizer.countTokens(w.text);
        const spans=sourceSpans(w),r=regions.find(r=>r.start<=spans[0][0]&&spans.at(-1)[1]<=r.end);
        if(w.tokens>budget||!r) {
            w.exception=w.tokens>budget?'oversized-core':'cross-scope-core';
            exceptions.push(w);
        }else w.region=r.id;
    }
    const stride=[],regionStats=[];
    for(const region of regions) {
        const offsets=tokenizer.offsets(region.view.text);if(!offsets.length)continue;
        const maxStart=Math.max(0,offsets.length-budget);
        const make=s=>{
            const w=tokenWindow(region.view,offsets,s,budget,tokenizer.countTokens);
            if(!w)return null;
            const raw=sourceSpans(w);
            assert.ok(raw.length&&raw.every(([a,b])=>a>=region.start&&b<=region.end),'Window crossed a structural scope');
            assert.ok(!/[\uD800-\uDBFF]$/u.test(w.text)&&!/^[\uDC00-\uDFFF]/u.test(w.text),'Broken Unicode boundary');
            return {...w,tokens:tokenizer.countTokens(w.text),region:region.id,method:'stride256'};
        };
        const ss=[];
        for(let s=0;s<maxStart;s+=ctx.protocol.strideTokens)ss.push(s);
        ss.push(maxStart);
        const sw=unique(ss.map(make).filter(Boolean));
        stride.push(...sw);
        regionStats.push({id:region.id,owner:region.owner,raw:sourceSpans(region.view),
            tokens:offsets.length,stride:sw.length});
    }
    const sort=ws=>unique(ws).sort((a,b)=>{
        const x=sourceSpans(a),y=sourceSpans(b);return x[0][0]-y[0][0]||x.at(-1)[1]-y.at(-1)[1];
    });
    const arms={semantic:sort(semantic),stride256:sort(stride)};
    assert.ok(Object.values(arms).every(ws=>ws.length),'Every source must remain searchable');
    const windows=new Map(),own=new Map(doc.index.embeddings);
    for(const [arm,ws] of Object.entries(arms))for(const [i,w] of ws.entries()) {
        if(!windows.has(w.text))windows.set(w.text,{text:w.text,vector:own.get(w.text),source:item.source.id,chunk:i,key:arm});
        w.input=hash(w.text);w.embedding=windows.get(w.text);
        w.ranges=item.canonical(sourceSpans(w));
    }
    return {arms,windows,regions:regionStats,exceptions:exceptions.map(w=>({reason:w.exception,tokens:w.tokens,raw:sourceSpans(w)})),
        originalSemanticCores:doc.chunks.filter(c=>c.layout==='semantic').length};
}
export function serializeGeometry(item) {
    const g=item.windows;
    return {source:item.source.id,regions:g.regions,exceptions:g.exceptions,originalSemanticCores:g.originalSemanticCores,
        arms:Object.fromEntries(Object.entries(g.arms).map(([arm,ws])=>[arm,ws.map(w=>({
            text:w.text,raw:sourceSpans(w),ranges:w.ranges,tokens:w.tokens,input:w.input,coreIndex:w.coreIndex,
            region:w.region,exception:w.exception,startToken:w.startToken,endToken:w.endToken
        }))]))};
}
