import assert from 'node:assert/strict';
import {hash} from './attention-context-common.mjs';

export function calibrate(boundaries,field,target) {
    const scores=boundaries.filter(b=>b.scorable).map(b=>b[field]).sort((a,b)=>a-b);
    assert.ok(scores.length&&scores.every(Number.isFinite));
    const choices=[];
    for(let i=0;i<scores.length;i++)if(i===0||scores[i]!==scores[i-1])choices.push({threshold:scores[i],dropped:i});
    choices.push({threshold:Number.MAX_VALUE,dropped:scores.length});
    choices.sort((a,b)=>Math.abs(a.dropped/scores.length-target)-Math.abs(b.dropped/scores.length-target)||a.dropped-b.dropped);
    return {...choices[0],target,scorable:scores.length,dropRate:choices[0].dropped/scores.length};
}
export function thresholdMask(boundaries,field,threshold) {
    return new Map(boundaries.map(b=>[b.id,!b.scorable||b[field]>=threshold]));
}
export function matchedCosineMask(boundaries,attentionMask) {
    const count=boundaries.filter(b=>b.scorable&&!attentionMask.get(b.id)).length;
    const sorted=boundaries.filter(b=>b.scorable).sort((a,b)=>a.cosine-b.cosine||
        (hash(a.id)<hash(b.id)?-1:hash(a.id)>hash(b.id)?1:0));
    const drop=new Set(sorted.slice(0,count).map(b=>b.id));
    return new Map(boundaries.map(b=>[b.id,!drop.has(b.id)]));
}
function rng(seed) {
    let state=seed>>>0;
    return ()=>{state=(state+0x6D2B79F5)>>>0;let t=state;
        t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);
        return ((t^(t>>>14))>>>0)/4294967296;};
}
export function randomMask(boundaries,mask,seed) {
    const strata=new Map(),result=new Map(mask);
    for(const b of boundaries) {
        if(!b.scorable)continue;
        const key=JSON.stringify([b.source,b.weights]);
        if(!strata.has(key))strata.set(key,[]);
        strata.get(key).push(b);
    }
    const stats={strata:strata.size,small:0,uniform:0,variable:0,variableBoundaries:0};
    for(const [key,values] of strata) {
        values.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
        const bits=values.map(b=>mask.get(b.id));
        if(values.length<2)stats.small++;
        else if(bits.every(b=>b===bits[0]))stats.uniform++;
        else{stats.variable++;stats.variableBoundaries+=values.length;}
        const random=rng(parseInt(hash(String(seed)+'\0'+key).slice(0,8),16));
        for(let i=bits.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[bits[i],bits[j]]=[bits[j],bits[i]];}
        values.forEach((b,i)=>result.set(b.id,bits[i]));
    }
    return {mask:result,stats};
}
export function maskStats(boundaries,mask,items) {
    const scorable=boundaries.filter(b=>b.scorable),dropped=boundaries.filter(b=>!mask.get(b.id));
    const endpoints={originalLone:0,originalPair:0,retainedNone:0,retainedOne:0,retainedTwo:0};
    for(const item of items)for(const ns of item.adapter.contributions.values()) {
        if(!ns.length)continue;
        endpoints[ns.length===1?'originalLone':'originalPair']++;
        const n=ns.filter(x=>mask.get(x.boundary)).length;
        endpoints[['retainedNone','retainedOne','retainedTwo'][n]]++;
    }
    return {eligible:boundaries.length,scorable:scorable.length,dropped:dropped.length,
        scorableDropRate:scorable.length?dropped.length/scorable.length:0,
        allEligibleDropRate:boundaries.length?dropped.length/boundaries.length:0,
        originalCoefficientRemoved:dropped.reduce((s,b)=>s+b.weights[0]+b.weights[1],0),endpoints};
}
export function armName(field,target,policy) {
    return field+'-d'+Math.round(target*100)+'-'+policy.name;
}
