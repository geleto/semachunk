import assert from 'node:assert/strict';
import {covers,joinViews,sliceView,sourceSpans} from '../../src/citations.js';
import {locateCore} from '../preview-prune-geometry.mjs';

// Rank whole units, then render in source order. Discontinuous source segments
// keep separate citations and have an uncited paragraph break between them.
export function pack(wide,core,anchor,values,thresholds,budget,count) {
    const {units,range}=anchor;
    assert.equal(values.length,units.length);
    assert.ok(values.every(Number.isFinite));
    const order=units.map((u,id)=>({...u,id})).concat({...range,id:-1}).sort((a,b)=>a.start-b.start);
    function segments(kept) {
        const spans=[];
        let group;
        for(const u of order) {
            if(u.id!==-1&&!kept.has(u.id)){group=undefined;continue;}
            if(group)group.end=u.end;
            else {group={start:u.start,end:u.end};spans.push(group);}
        }
        return spans;
    }
    function render(kept,withCitations) {
        if(!kept.size)return withCitations?core:core.text;
        if(kept.size===units.length)return withCitations?wide:wide.text;
        const spans=segments(kept);
        if(!withCitations)return spans.map(({start,end})=>wide.text.slice(start,end)).join('\n\n');
        return joinViews(spans.map(({start,end})=>sliceView(wide,start,end)),'\n\n');
    }
    const sorted=units.map((u,i)=>({i,score:values[i],distance:Math.max(range.start-u.end,u.start-range.end,0)}))
        .sort((a,b)=>b.score-a.score||a.distance-b.distance||a.i-b.i);
    const result=new Map(), kept=new Set();
    let at=0;
    for(const threshold of [...thresholds].sort((a,b)=>b-a)) {
        let end=at;
        while(end<sorted.length&&sorted[end].score>=threshold)end++;
        while(at<end) {
            const id=sorted[at++].i;
            kept.add(id);
            if(count(render(kept,false))>budget)kept.delete(id);
        }
        const view=render(kept,true),tokens=count(view.text);
        assert.ok(tokens<=budget);
        locateCore(view,core);
        assert.ok(covers(sourceSpans(wide),sourceSpans(view)));
        result.set(threshold,{view,tokens,kept:new Set(kept),admitted:end});
    }
    return result;
}
