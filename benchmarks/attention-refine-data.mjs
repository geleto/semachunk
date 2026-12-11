import assert from 'node:assert/strict';
import {join} from 'node:path';
import {prepareFold} from './preview-prune-data.mjs';
import {unitCover} from './attention-context-units.mjs';
import {readGzip,writeGzip,hash} from './attention-refine-common.mjs';
export async function prepare(ctx,fold) {
    const data=await prepareFold(ctx,fold);
    const old=await readGzip(join(ctx.priorDirectory,'attention-'+fold+'.json.gz'));
    const lookup=new Map(old.rows.map(r=>[JSON.stringify([r.source,r.coreIndex]),new Map(r.scores)]));
    for(const item of data.items)for(const p of item.previews) {
        p.coreTokens=p.coreUnits.reduce((s,k)=>s+p.window.groups[k].length,0);
        p.structure=unitCover(item.doc,p.view).units.some(u=>['code','table'].includes(u.type))||
            (p.core.text.trimEnd().endsWith(':')&&/^\s*(?:[-*+] |\d+[.)] )/m.test(p.view.text));
        const row=lookup.get(JSON.stringify([p.source,p.coreIndex]));assert.ok(row);
        for(const u of p.units)u.attention=row.get(u.key);
    }
    const inputs=data.items.flatMap(item=>item.previews.map(p=>({source:p.source,coreIndex:p.coreIndex,reason:p.reason,
        inputHash:p.inputHash,ids:p.window.ids,groups:p.window.groups,coreUnits:p.coreUnits,coreTokens:p.coreTokens,structure:p.structure,
        units:p.units.map(u=>({key:u.key,attention:u.attention??null}))})));
    const path=join(ctx.directory,'inputs-'+fold+'.json.gz'),out={stamp:ctx.stamp,inputHash:hash(JSON.stringify(inputs)),inputs};
    try{assert.deepEqual(await readGzip(path),out);}catch(e){if(e.code!=='ENOENT')throw e;await writeGzip(path,out);}
    return data;
}
export async function attach(ctx,data,fold) {
    const inputs=await readGzip(join(ctx.directory,'inputs-'+fold+'.json.gz'));
    const features=await readGzip(join(ctx.directory,'features-'+fold+'.json.gz'));
    assert.equal(features.inputHash,inputs.inputHash);assert.deepEqual(features.stamp,ctx.stamp);
    const lookup=new Map(features.rows.map(r=>[JSON.stringify([r.source,r.coreIndex]),r]));
    for(const item of data.items)for(const p of item.previews)if(!p.reason) {
        const row=lookup.get(JSON.stringify([p.source,p.coreIndex]));assert.equal(row.inputHash,p.inputHash);
        for(const u of p.units){u.features=row.units.find(x=>x.key===u.key);assert.ok(u.features);}
    }
    return features.stats;
}
