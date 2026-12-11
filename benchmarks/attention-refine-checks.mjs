import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {candidates,score,guarded,buildArms} from './attention-refine-recipes.mjs';
import {sliceView,sourceSpans} from '../src/citations.js';
test('direction mixtures combine each pair before maximizing over core units',()=>{
    const pair=(a,b)=>({raw:Array.from({length:6},()=>[a,b]),gap:0});
    const unit={features:{pairs:[pair(10,0),pair(0,10)]}},p={window:{ids:Array(256)}};
    const r={method:'feature',feature:'raw',pool:'all',weights:[.5,.5,0]};
    assert.equal(score(unit,r,p),5);assert.equal(score(unit,{...r,weights:[0,0,1]},p),10);
    assert.equal(score({features:{pairs:[pair(.4,.8)]}},{...r,weights:[.25,.25,.5]},p),.7);
    assert.equal(score(unit,{...r,weights:[1,0,0]},p),10);
});
test('grid contains normalized directional simplex, value and calibration controls',async()=>{
    const protocol=JSON.parse(await readFile(new URL('./attention-refine-protocol.json',import.meta.url),'utf8'));
    const all=candidates(protocol),directions=Object.values(all).filter(r=>r.family==='direction');
    assert.equal(Object.keys(all).length,178);assert.equal(directions.length,60);
    assert.equal(new Set(directions.map(r=>JSON.stringify(r.weights))).size,15);
    for(const r of Object.values(all))if(r.weights)assert.equal(r.weights.reduce((a,b)=>a+b),1);
    for(const family of ['vnorm','vshare','vvector','geometry','guard'])assert.ok(Object.values(all).some(r=>r.family===family));
});
test('guards preserve weak/structured anchors and do not impose retention quotas',()=>{
    assert.equal(guarded({coreTokens:11,structure:false},'weak'),true);
    assert.equal(guarded({coreTokens:12,structure:false},'weak'),false);
    assert.equal(guarded({coreTokens:12,structure:true},'weak'),false);
    assert.equal(guarded({coreTokens:12,structure:true},'structure'),true);
    const text='Old material.\n\nCore text.\n\nNew detail.',a=text.indexOf('Core'),b=a+'Core text.'.length;
    const view={text,sourceId:'test',citations:[{start:0,end:text.length,outputStart:0,outputEnd:text.length}]};
    const core=sliceView(view,a,b);
    const p={source:'test',coreIndex:0,core,view,reason:null,coreTokens:2,structure:false,contextCost:4,
        units:[{key:'s0',start:0,end:13,outside:true,cost:2,attention:.2},{key:'s1',start:b+2,end:text.length,outside:true,cost:2,attention:.8}]};
    const item={source:{id:'test'},doc:{index:{embeddings:[]}},previews:[p],canonical:spans=>spans};
    const arms=buildArms(item,{plain:{method:'current',threshold:.5},guard:{method:'current',threshold:.5,guard:'weak'},
        none:{method:'current',threshold:1},all:{method:'current',threshold:0}}, {countTokens:t=>t.split(/\s+/).length});
    assert.equal(arms.arms.guard[0].text,text);assert.equal(arms.arms.all[0].text,text);
    assert.equal(arms.arms.none[0].text,core.text);assert.equal(arms.arms.plain[0].text,'Core text.\n\nNew detail.');
    assert.deepEqual(sourceSpans(arms.arms.none[0]),sourceSpans(core));
    assert.equal(arms.retention.guard[0].guarded,true);assert.equal(p.reason,null);
});
