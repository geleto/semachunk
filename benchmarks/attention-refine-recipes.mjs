import assert from 'node:assert/strict';
import {buildArms as oldBuild} from './preview-prune-geometry.mjs';
import {rateThreshold} from './preview-prune-common.mjs';
const means=[.5,.5,0],max=[0,0,1];
export function candidates(protocol) {
    const out={unpruned:{method:'unpruned',family:'control',cost:0},current:{method:'current',family:'control',threshold:.5,cost:1},
        drop:{method:'drop',family:'control',cost:0},cosine:{method:'cosine',family:'control',threshold:.5,cost:.5}};
    let index=0;
    function add(family,feature,pool,weights,thresholds,more={}) {
        for(const threshold of thresholds)out['r'+String(index++).padStart(3,'0')]={family,feature,pool,weights,threshold,method:'feature',
            cost:({direction:1,layers:1.1,renorm:1.2,geometry:1.5,vnorm:2,vshare:2.1,vvector:3}[family]??1)+weights.filter(x=>x!==0&&x!==.5&&x!==1).length*.01,...more};
    }
    for(let a=0;a<=4;a++)for(let b=0;b<=4-a;b++)add('direction','raw','all',[a/4,b/4,(4-a-b)/4],protocol.thresholds);
    for(const pool of ['last3','last1'])for(const w of [means,max])add('layers','raw',pool,w,protocol.thresholds);
    for(const w of [means,max])add('renorm','renorm','all',w,protocol.thresholds);
    for(const pool of ['all','last1'])for(const w of [means,max])add('vnorm','vnorm',pool,w,protocol.valueThresholds);
    for(const w of [means,max])add('vshare','vshare','all',w,protocol.valueThresholds);
    for(const w of [means,max])add('vvector','vvector','last1',w,protocol.valueThresholds);
    for(const geometry of protocol.geometry)for(const w of [means,max])add('geometry','raw','all',w,protocol.thresholds,{geometry});
    for(const guard of ['weak','structure'])out['current-'+guard]={...out.current,family:'guard',guard,cost:1.1};
    return out;
}
export const guarded=(p,guard)=>!!guard&&(p.coreTokens<12||(guard==='structure'&&p.structure));
export function score(unit,recipe,preview) {
    if(recipe.method==='current')return unit.attention;
    if(recipe.method==='cosine')return unit.cosine;
    assert.equal(recipe.method,'feature');
    const {weights,feature,pool}=recipe;
    return Math.max(...unit.features.pairs.map(pair=>{
        const rows=pair[feature];assert.ok(rows);
        const active=feature==='vvector'?rows:pool==='last1'?rows.slice(5):pool==='last3'?rows.slice(3):rows;
        const directions=[0,1].map(d=>active.reduce((s,r)=>s+r[d],0)/active.length);
        let value=weights[0]*directions[0]+weights[1]*directions[1]+weights[2]*Math.max(...directions);
        if(recipe.geometry){const [gamma,delta]=recipe.geometry;value*=(256/preview.window.ids.length)**gamma*(1+pair.gap/32)**delta;}
        assert.ok(Number.isFinite(value));return value;
    }));
}
export function buildArms(item,recipes,tokenizer) {
    const arms={},retention={},windows=new Map();
    for(const [name,recipe] of Object.entries(recipes)) {
        const previews=item.previews.map(p=>({...p,reason:p.reason??(guarded(p,recipe.guard)?'guard':null),
            units:p.units.map(u=>({...u,refine:!p.reason&&!guarded(p,recipe.guard)&&['feature','current','cosine'].includes(recipe.method)?score(u,recipe,p):0}))}));
        const translated=['feature','current','cosine'].includes(recipe.method)?{method:'refine',threshold:recipe.threshold}:recipe;
        const built=oldBuild({...item,previews},{[name]:translated},tokenizer);
        for(const w of built.arms[name]) {
            if(!windows.has(w.text))windows.set(w.text,w.embedding);
            w.embedding=windows.get(w.text);
        }
        arms[name]=built.arms[name];retention[name]=built.retention[name].map((r,i)=>({...r,
            eligible:!item.previews[i].reason,guarded:!item.previews[i].reason&&guarded(item.previews[i],recipe.guard)}));
    }
    return {arms,retention,windows};
}
export function finalists(protocol,selection,previews) {
    const recipes={...selection.recipes};
    const winner=recipes[selection.winner],units=previews.filter(p=>!p.reason&&!guarded(p,winner.guard))
        .flatMap(p=>p.units.map(u=>({...u,winnerScore:score(u,winner,p)})));
    const available=units.reduce((s,u)=>s+u.cost,0);
    const probability=available?units.filter(u=>u.winnerScore>=winner.threshold).reduce((s,u)=>s+u.cost,0)/available:1;
    const cosine=available?rateThreshold(units,'cosine',probability):{threshold:-1};
    recipes['cosine-rate']={method:'cosine',threshold:cosine.threshold,guard:winner.guard,family:'diagnostic',cost:.5};
    for(const seed of protocol.randomSeeds)recipes['random-'+seed]={method:'random',probability,seed,guard:winner.guard,family:'diagnostic',cost:0};
    return recipes;
}
