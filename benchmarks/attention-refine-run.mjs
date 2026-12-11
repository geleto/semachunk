import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {sourceSpans} from '../src/citations.js';
import {context,here,readJSON,readGzip,writeGzip,freezeJSON,hash} from './attention-refine-common.mjs';
import {prepare,attach} from './attention-refine-data.mjs';
import {candidates,buildArms,finalists} from './attention-refine-recipes.mjs';
import {cosineScores,embeddingStage} from './preview-prune-embeddings.mjs';
import {audit} from './window-baseline-embeddings.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';

const [fold='development',phase='grid']=process.argv.slice(2),ctx=await context();
assert.ok(ctx.protocol.folds.includes(fold));assert.ok(['prepare','grid','guards','final'].includes(phase));
assert.ok(fold==='development'||['prepare','final'].includes(phase));
console.log('RUN_DIRECTORY='+ctx.directory);
const started=performance.now(),data=await prepare(ctx,fold);
async function features() {
    const path=join(ctx.directory,'features-'+fold+'.json.gz');
    try{await access(path);}catch(e){
        if(e.code!=='ENOENT')throw e;
        await new Promise((resolve,reject)=>{
            const child=spawn(join(here,'.cache/attention-refine/python/Scripts/python.exe'),
                [join(here,'attention-refine-features.py'),ctx.directory,fold],{stdio:'inherit',windowsHide:true});
            child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error('Feature extraction exited '+code)));
        });
    }
    return attach(ctx,data,fold);
}
async function run(recipes,label,featureStats,units) {
    const target=join(ctx.directory,'results-'+fold+'-'+label+'.json.gz');
    try{assert.deepEqual((await readGzip(target)).stamp,ctx.stamp);console.log('Cached',target);return target;}
    catch(e){if(e.code!=='ENOENT')throw e;}
    const start=performance.now(),active={...ctx,protocol:{...ctx.protocol,arms:Object.keys(recipes)}};
    for(const item of data.items)item.windows=buildArms(item,recipes,data.tokenizer);
    const geometry=data.items.map(item=>({source:item.source.id,domain:item.spec.domain,retention:item.windows.retention,
        arms:Object.fromEntries(Object.entries(item.windows.arms).map(([name,ws])=>[name,ws.map(w=>({text:w.text,raw:sourceSpans(w),
            ranges:w.ranges,tokens:w.tokens,input:w.input,coreIndex:w.coreIndex}))]))}));
    const geometryPath=join(ctx.directory,'geometry-'+fold+'-'+label+'.json.gz');
    try{assert.deepEqual(await readGzip(geometryPath),geometry);}catch(e){if(e.code!=='ENOENT')throw e;await writeGzip(geometryPath,geometry);}
    const windows=await embeddingStage(ctx,data.items,data.tokenizer,fold+'-'+label);
    for(const item of data.items)item.search=await prepareSearch(active,item,data.tokenizer.countTokens);
    const runs=await evaluate(active,data.items,fold,data.tokenizer);
    const old=await readGzip(join(ctx.priorDirectory,'results-'+fold+'-'+(fold==='development'?'candidates':'final')+'.json.gz'));
    for(const r of runs){
        const before=old.runs.find(x=>x.composition===r.composition);assert.equal(r.questions.length,before.questions.length);
        for(const [i,q] of r.questions.entries())for(const [name,prior] of [['unpruned','unpruned'],['current','attention-t0p5']])
            for(const mode of ['dense','default']) {
                const b=before.questions[i];assert.equal(q.id,b.id);assert.equal(q.source,b.source);
                const signature=(run,indices)=>indices.map(j=>[run.views[j].source,run.views[j].raw,run.views[j].text]);
                assert.deepEqual(signature(r,q.hits[name+'/'+mode]),signature(before,b.hits[prior+'/'+mode]),name+' hit parity');
                assert.ok(q.scores[name+'/'+mode].every((s,j)=>Math.abs(s-b.scores[prior+'/'+mode][j])<1e-10),name+' score parity');
            }
    }
    await writeGzip(target,{stamp:ctx.stamp,fold,phase:label,recipes,census:data.census,featureStats,
        embeddingStages:[units,windows],geometrySHA256:hash(await readFile(geometryPath)),runs,
        seconds:(performance.now()-start)/1000,peakRss:process.resourceUsage().maxRSS*1024});
    console.log('Saved',target,Math.round((performance.now()-start)/1000)+'s');return target;
}
try{
    if(phase==='prepare')process.exit(0);
    const stats=await features();
    if(fold==='development')await audit(ctx,data.items,data.tokenizer);
    else assert.ok((await readJSON(join(ctx.directory,'drift-audit.json'))).passed);
    const units=await cosineScores(ctx,data,fold),all=candidates(ctx.protocol);
    const controls=Object.fromEntries(Object.entries(all).filter(([,r])=>r.family==='control'));
    if(phase==='grid') {
        const experimental=Object.entries(all).filter(([,r])=>r.family!=='control'),batches=[];
        for(let i=0;i<experimental.length;i+=20) {
            const label='grid-'+Math.floor(i/20),path=await run({...controls,...Object.fromEntries(experimental.slice(i,i+20))},label,stats,units);
            batches.push({label,path:path.split(/[\\/]/).at(-1),sha256:hash(await readFile(path))});
        }
        await freezeJSON(join(ctx.directory,'grid-complete.json'),{stamp:ctx.stamp,recipes:all,batches});
    } else if(phase==='guards') {
        const selected=await readJSON(join(ctx.directory,'selection-stage1.json'));assert.deepEqual(selected.stamp,ctx.stamp);
        assert.equal(selected.gridSHA256,hash(await readFile(join(ctx.directory,'grid-complete.json'))));
        const best=all[selected.best];assert.ok(best);
        await run({...controls,best:{...best},'best-weak':{...best,guard:'weak',cost:best.cost+.1},
            'best-structure':{...best,guard:'structure',cost:best.cost+.2},
            'current-weak':all['current-weak'],'current-structure':all['current-structure']},'guards',stats,units);
    } else {
        const selection=await readJSON(join(ctx.directory,'selection.json'));assert.deepEqual(selection.stamp,ctx.stamp);
        assert.equal(selection.guardsSHA256,hash(await readFile(join(ctx.directory,'results-development-guards.json.gz'))));
        await run(finalists(ctx.protocol,selection,data.items.flatMap(i=>i.previews)),'final',stats,units);
    }
    console.log('Finished',fold,phase,Math.round((performance.now()-started)/1000)+'s');
}finally{data.tokenizer.close();}
