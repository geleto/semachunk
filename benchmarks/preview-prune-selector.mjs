import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {attentionModel,boundaryScore} from './attention-context-runtime/model.mjs';
import {withinLimits} from './attention-context-common.mjs';
import {here,hash,readJSON,readGzip,writeGzip,freezeJSON} from './preview-prune-common.mjs';

export function scoreUnits(output,preview,layers) {
    return preview.units.map(u=>{
        const score=boundaryScore(output,preview.window,preview.coreUnits,[u.key],layers);
        assert.ok(Number.isFinite(score));return [u.key,score];
    });
}
async function longFixtures(ctx,selector,model) {
    const spec=await readJSON(join(here,'attention-context-fixtures.json')),fixtures=[];
    for(const c of spec.cases)for(const target of [384,512]) {
        const padding=[];
        // Repeat the already frozen neutral padding to fill the longer bands.
        for(let i=0;;i++) {
            const p=spec.padding[i%spec.padding.length];
            if(selector.encode([...padding,p,c.core,c.relevant].join('\n\n')).length+2>target)break;
            padding.push(p);
        }
        const make=text=>{
            const core=[...padding.map((text,i)=>({text,unit:'c'+i})),{text:c.core,unit:'core'}];
            if(!c.coreFirst)core.reverse();
            const ordered=c.coreFirst?[...core,{text,unit:'candidate'}]:[{text,unit:'candidate'},...core];
            const window=selector.assemble(ordered.flatMap((s,i)=>i?[{text:'\n\n'},s]:[s]),512);
            assert.ok(window.fits);
            return {...window,coreUnits:core.map(s=>s.unit)};
        };
        const relevant=make(c.relevant),distractor=make(c.distractor);
        assert.equal(relevant.ids.length,distractor.ids.length);
        assert.ok(relevant.ids.length>(target===384?256:384));
        fixtures.push({id:c.id+'-'+target,family:c.family,band:target,relevant,distractor});
    }
    await freezeJSON(join(ctx.directory,'long-fixtures-inputs.json'),{sourceHash:hash(JSON.stringify(spec)),fixtures});
    const rows=[];
    for(const f of fixtures) {
        const row={id:f.id,family:f.family,band:f.band,tokens:f.relevant.ids.length};
        for(const side of ['relevant','distractor']) {
            const w=f[side],result=await model.forward(w);
            try{row[side]=boundaryScore(result.output,w,w.coreUnits,['candidate'],ctx.protocol.selector.layers);}
            finally{result.dispose();}
        }
        rows.push(row);
    }
    const groups=key=>Object.fromEntries([...new Set(rows.map(r=>r[key]))].map(k=>[k,{
        wins:rows.filter(r=>r[key]===k&&r.relevant>r.distractor).length,total:rows.filter(r=>r[key]===k).length}]));
    return {rows,wins:rows.filter(r=>r.relevant>r.distractor).length,families:groups('family'),bands:groups('band'),
        note:'Diagnostic only; fixed all-six-layer scorer, no retry or selection from these outcomes.'};
}
export async function attentionScores(ctx,data,fold) {
    const path=join(ctx.directory,'attention-'+fold+'.json.gz'),previews=data.items.flatMap(i=>i.previews);
    const identities=previews.map(p=>[p.source,p.coreIndex,p.inputHash]);let saved;
    try{saved=await readGzip(path);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(!saved)for(const run of ctx.protocol.reuseAttentionFrom??[]) {
        const directory=join(here,'.cache/preview-prune',run),oldPath=join(directory,'attention-'+fold+'.json.gz');
        let old;
        try{old=await readGzip(oldPath);}catch(e){if(e.code==='ENOENT')continue;throw e;}
        const manifest=await readJSON(join(directory,'manifest.json'));
        assert.deepEqual(manifest.stamp,old.stamp);
        assert.deepEqual(old.stamp.parent,ctx.stamp.parent,'Cached model/runtime dependency changed');
        assert.deepEqual(manifest.protocol.selector,ctx.protocol.selector,'Cached attention settings changed');
        if(old.inputHash!==hash(JSON.stringify(identities)))continue;
        saved={...old,stamp:ctx.stamp,stats:{calls:0,modelMs:0,peakRss:0,seconds:0},
            reusedFrom:{run,artifactSHA256:hash(await readFile(oldPath)),originalStats:old.stats,
                note:'Identical complete inputs, memberships, pinned model and symmetric scoring kernel; selection/rendering changed only.'}};
        await writeGzip(path,saved);
        if(fold==='development')await freezeJSON(join(ctx.directory,'long-fixtures-inputs.json'),
            await readJSON(join(directory,'long-fixtures-inputs.json')));
        console.log(fold,'reused identical attention inputs from',run);break;
    }
    if(saved) {
        assert.deepEqual(saved.stamp,ctx.stamp);assert.equal(saved.inputHash,hash(JSON.stringify(identities)));
        assert.equal(saved.rows.length,previews.length);
        saved.rows.forEach((row,i)=>{
            assert.equal(row.reason,previews[i].reason);
            const scores=new Map(row.scores);for(const u of previews[i].units)if(!previews[i].reason){
                u.attention=scores.get(u.key);assert.ok(Number.isFinite(u.attention));
            }
        });
        return {path,stats:saved.stats,reused:true};
    }
    const eligible=previews.filter(p=>!p.reason);assert.ok(eligible.length,'No complete previews fit the attention selector');
    const started=performance.now(),model=await attentionModel(ctx.protocol),rows=[];let contract,fixtures;
    try{
        const longest=eligible.reduce((a,b)=>a.window.ids.length>b.window.ids.length?a:b);
        contract=await model.contract(longest.window);
        if(fold==='development')fixtures=await longFixtures(ctx,data.selector,model);
        for(const p of previews) {
            let scores=[];
            if(!p.reason) {
                const result=await model.forward(p.window);
                try{scores=scoreUnits(result.output,p,ctx.protocol.selector.layers);}
                finally{result.dispose();}
                const map=new Map(scores);for(const u of p.units)u.attention=map.get(u.key);
            }
            rows.push({source:p.source,coreIndex:p.coreIndex,reason:p.reason,scores});
            if(rows.length%200===0)console.log(fold,'attention',rows.length+'/'+previews.length);
            withinLimits(started,ctx.protocol);
        }
        const result={stamp:ctx.stamp,inputHash:hash(JSON.stringify(identities)),rows,contract,fixtures,
            stats:{...model.stats(),seconds:(performance.now()-started)/1000}};
        await writeGzip(path,result);
        console.log(fold,'attention complete',JSON.stringify(result.stats),fixtures?'fixture wins '+fixtures.wins+'/24':'');
        return {path,stats:result.stats,reused:false};
    }finally{await model.close();}
}
