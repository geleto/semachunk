import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {context as parentContext,here,hash,readJSON,freezeJSON} from './context-reweight-common.mjs';
export {here,hash,readJSON,readGzip,writeJSON,writeGzip,freezeJSON} from './attention-context-common.mjs';

export async function context() {
    const parent=await parentContext(),spec=await readJSON(join(here,'preview-prune-protocol.json'));
    assert.equal(parent.fingerprint,spec.parent);
    const prior=await readJSON(join(here,'attention-context-protocol.json'));
    const protocol={...spec,baseline:parent.protocol.baseline,selector:{...prior.selector,...spec.selector}};
    const files=[...(await readdir(here)).filter(f=>/^preview-prune-.*\.mjs$/.test(f)&&!f.endsWith('-checks.mjs')),
        'window-baseline-search.mjs','window-baseline-embeddings.mjs'].sort();
    const digests=await Promise.all(files.map(async f=>[f,hash((await readFile(join(here,f),'utf8')).replaceAll('\r\n','\n'))]));
    const stamp={parent:parent.stamp,protocolHash:hash(JSON.stringify(protocol)),codeHash:hash(JSON.stringify(digests))};
    const fingerprint=hash(JSON.stringify(stamp)).slice(0,20),directory=join(here,'.cache/preview-prune',fingerprint);
    await mkdir(directory,{recursive:true});
    await freezeJSON(join(directory,'manifest.json'),{protocol,stamp,digests});
    return {...parent,protocol,stamp,fingerprint,directory,parentDirectory:parent.directory,
        referenceDirectory:join(here,'.cache/window-baseline',protocol.referenceWindows)};
}
export const recipeName=(method,threshold)=>method+'-t'+String(threshold).replace('.','p');
export function candidates(protocol) {
    return {unpruned:{method:'unpruned'},'drop-context':{method:'drop'},
        ...Object.fromEntries(['attention','cosine'].flatMap(method=>protocol.thresholds[method].map(threshold=>
            [recipeName(method,threshold),{method,threshold}])))};
}
export function rateThreshold(units,field,target) {
    const ordered=[...units].sort((a,b)=>a[field]-b[field]),total=ordered.reduce((s,u)=>s+u.cost,0);
    assert.ok(total>0&&ordered.every(u=>Number.isFinite(u[field])));
    let retained=total,best={threshold:ordered[0][field],fraction:1,error:Math.abs(1-target)};
    for(let i=0;i<ordered.length;) {
        const score=ordered[i][field];
        while(i<ordered.length&&ordered[i][field]===score)retained-=ordered[i++].cost;
        const threshold=i<ordered.length?ordered[i][field]:score+1e-9;
        const fraction=retained/total,error=Math.abs(fraction-target);
        if(error<best.error)best={threshold,fraction,error};
    }
    return best;
}
export function finalists(protocol,selection,previews) {
    const all=candidates(protocol),names=new Set(['unpruned','drop-context',selection.attention,selection.cosine,selection.comparator]);
    const units=previews.filter(p=>!p.reason).flatMap(p=>p.units);
    const total=units.reduce((s,u)=>s+u.cost,0);assert.ok(total>0);
    const probability=units.filter(u=>u.attention>=selection.threshold).reduce((s,u)=>s+u.cost,0)/total;
    const cosine=rateThreshold(units,'cosine',probability);
    return {...Object.fromEntries([...names].map(n=>[n,all[n]])),
        'cosine-rate':{method:'cosine',threshold:cosine.threshold,diagnostic:true,targetFraction:probability},
        ...Object.fromEntries(protocol.randomSeeds.map(seed=>['random-'+seed,{method:'random',probability,seed}]))};
}
