import assert from 'node:assert/strict';
import {covers,sourceSpans} from '../src/citations.js';

function boundary(citations,offset,start) {
    for(const r of citations) {
        if(start?r.start<=offset&&offset<r.end:r.start<offset&&offset<=r.end)
            return r.end-r.start===r.outputEnd-r.outputStart?r.outputStart+offset-r.start:start?r.outputStart:r.outputEnd;
    }
}

// Parser leaves, with code/tables indivisible and exact gaps kept outside scoring membership.
export function unitCover(doc,chunk) {
    const spans=sourceSpans(chunk),children=new Map(),candidates=[];
    for(const n of doc.nodes) {
        if(n.retrievalOnly)continue;
        if(!children.has(n.parentId))children.set(n.parentId,[]);
        children.get(n.parentId).push(n);
    }
    function visit(n) {
        if(!n.citations?.length || n.retrievalOnly)return;
        const ns=sourceSpans(n),inside=covers(spans,ns);
        if(!ns.some(([a,b])=>spans.some(([s,t])=>a<t&&s<b)))return;
        const kids=children.get(n.id)??[];
        const atomic=['code','table'].includes(n.type);
        if(inside && (atomic || !kids.length)) {
            const start=boundary(chunk.citations,n.citations[0].start,true);
            const end=boundary(chunk.citations,n.citations.at(-1).end,false);
            if(start!==undefined&&end>start&&chunk.text.slice(start,end).trim())candidates.push({id:n.id,type:n.type,start,end});
        } else if(!atomic)kids.forEach(visit);
    }
    for(const n of children.get(null)??[])visit(n);
    candidates.sort((a,b)=>a.start-b.start||b.end-a.end);
    const units=[];
    for(const u of candidates) {
        if(units.length && u.start<units.at(-1).end) {
            assert.ok(u.end<=units.at(-1).end,'Overlapping incomparable unit mappings');
            continue;
        }
        units.push(u);
    }
    const slices=[];let at=0;
    for(const u of units) {
        if(at<u.start)slices.push({text:chunk.text.slice(at,u.start)});
        slices.push({text:chunk.text.slice(u.start,u.end),unit:u.id});
        at=u.end;
    }
    if(at<chunk.text.length)slices.push({text:chunk.text.slice(at)});
    assert.equal(slices.map(s=>s.text).join(''),chunk.text);
    return {text:chunk.text,units,slices};
}

function sliceUnits(cover,start,end,prefix) {
    // A selected interval takes its adjacent preceding gap; trailing gap belongs to the last unit.
    const from=start===0?0:cover.units[start-1].end;
    const to=end===cover.units.length?cover.text.length:cover.units[end-1].end;
    const slices=[];let at=from;
    for(const u of cover.units.slice(start,end)) {
        if(at<u.start)slices.push({text:cover.text.slice(at,u.start)});
        slices.push({text:cover.text.slice(u.start,u.end),unit:prefix+u.id});
        at=u.end;
    }
    if(at<to)slices.push({text:cover.text.slice(at,to)});
    return slices;
}
export function edgeWindow(left,right,tokenizer,budget) {
    if(!left.units.length||!right.units.length)return {reason:'no-units'};
    let lo=left.units.length-1,hi=1,blockedLeft=false,blockedRight=false;
    const make=(l,r)=>{
        const a=sliceUnits(left,l,left.units.length,'L'),b=sliceUnits(right,0,r,'R');
        const window=tokenizer.assemble([...a,{text:'\n\n'},...b],budget);
        return {...window,left:a.filter(s=>s.unit!==undefined).map(s=>s.unit),
            right:b.filter(s=>s.unit!==undefined).map(s=>s.unit),
            sideTokens:[tokenizer.encode(a.map(s=>s.text).join('')).length,tokenizer.encode(b.map(s=>s.text).join('')).length]};
    };
    let window=make(lo,hi);
    if(!window.fits)return {reason:'edge-pair-too-long',tokens:window.ids.length};
    for(;;) {
        const canLeft=lo>0&&!blockedLeft,canRight=hi<right.units.length&&!blockedRight;
        if(!canLeft&&!canRight)break;
        const takeLeft=canLeft&&(!canRight||window.sideTokens[0]<=window.sideTokens[1]);
        const candidate=make(lo-(takeLeft?1:0),hi+(takeLeft?0:1));
        if(candidate.fits){window=candidate;if(takeLeft)lo--;else hi++;}
        else if(takeLeft)blockedLeft=true;else blockedRight=true;
    }
    if(!window.left.some(u=>window.groups[u]?.length)||!window.right.some(u=>window.groups[u]?.length))
        return {reason:'no-scored-pair',tokens:window.ids.length};
    return {window,reason:null};
}
