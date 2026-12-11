import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sourceSpans} from '../src/citations.js';
import {context,hash,readJSON,readGzip,writeGzip,candidates,finalists,freezeJSON} from './preview-prune-common.mjs';
import {prepareFold} from './preview-prune-data.mjs';
import {buildArms} from './preview-prune-geometry.mjs';
import {attentionScores} from './preview-prune-selector.mjs';
import {cosineScores,embeddingStage} from './preview-prune-embeddings.mjs';
import {audit} from './window-baseline-embeddings.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';

const [fold='development',phase='candidates']=process.argv.slice(2),ctx=await context();
assert.ok(ctx.protocol.folds.includes(fold));assert.ok(['census','scores','candidates','final'].includes(phase));
assert.ok(fold==='development'||phase!=='candidates');
const target=join(ctx.directory,'results-'+fold+'-'+phase+'.json.gz');
try{assert.deepEqual((await readGzip(target)).stamp,ctx.stamp);console.log('Completed',target);process.exit(0);}
catch(e){if(e.code!=='ENOENT')throw e;}
let selection;
if(phase==='final') {
    selection=await readJSON(join(ctx.directory,'selection.json'));assert.deepEqual(selection.stamp,ctx.stamp);
    assert.equal(selection.developmentSHA256,hash(await readFile(join(ctx.directory,'results-development-candidates.json.gz'))));
}
const started=performance.now(),data=await prepareFold(ctx,fold);
try{
    console.log('RUN_DIRECTORY='+ctx.directory);
    if(phase==='census')process.exit(0);
    const attention=await attentionScores(ctx,data,fold);
    if(phase==='scores')process.exit(0);
    if(fold==='development')await audit(ctx,data.items,data.tokenizer);
    else assert.ok((await readJSON(join(ctx.directory,'drift-audit.json'))).passed);
    const units=await cosineScores(ctx,data,fold),recipes=phase==='candidates'?candidates(ctx.protocol):
        finalists(ctx.protocol,selection,data.items.flatMap(i=>i.previews));
    const active={...ctx,protocol:{...ctx.protocol,arms:Object.keys(recipes)}};
    for(const item of data.items)item.windows=buildArms(item,recipes,data.tokenizer);
    const geometry=data.items.map(item=>({source:item.source.id,domain:item.spec.domain,
        retention:item.windows.retention,arms:Object.fromEntries(Object.entries(item.windows.arms).map(([name,ws])=>
            [name,ws.map(w=>({text:w.text,raw:sourceSpans(w),ranges:w.ranges,tokens:w.tokens,input:w.input,coreIndex:w.coreIndex}))]))}));
    const geometryPath=join(ctx.directory,'geometry-'+fold+'-'+phase+'.json.gz');
    try{assert.equal(hash(JSON.stringify(await readGzip(geometryPath))),hash(JSON.stringify(geometry)),'Frozen selected geometry changed');}
    catch(e){if(e.code!=='ENOENT')throw e;await writeGzip(geometryPath,geometry);}
    const windows=await embeddingStage(ctx,data.items,data.tokenizer,fold+'-'+phase);
    for(const item of data.items)item.search=await prepareSearch(active,item,data.tokenizer.countTokens);
    const runs=await evaluate(active,data.items,fold,data.tokenizer);
    const reference=await readGzip(join(ctx.referenceDirectory,'results-'+fold+'.json.gz'));
    for(const run of runs) {
        const old=reference.runs.find(r=>r.composition===run.composition);
        assert.equal(run.questions.length,old.questions.length);
        run.questions.forEach((q,i)=>{
            const before=old.questions[i];assert.equal(q.id,before.id);assert.equal(q.source,before.source);
            for(const mode of ['dense','default']) {
                const identity=(r,ids)=>ids.map(id=>{const v=r.views[id];return [v.source,v.raw,v.text];});
                assert.equal(hash(JSON.stringify(identity(run,q.hits['unpruned/'+mode]))),
                    hash(JSON.stringify(identity(old,before.hits['semantic/'+mode]))),'Unpruned baseline hit parity failed');
                assert.ok(q.scores['unpruned/'+mode].every((s,j)=>Math.abs(s-before.scores['semantic/'+mode][j])<1e-10));
            }
        });
    }
    const result={stamp:ctx.stamp,fold,phase,recipes,census:data.census,attention,embeddingStages:[units,windows],
        geometrySHA256:hash(await readFile(geometryPath)),runs,seconds:(performance.now()-started)/1000,
        peakRss:process.resourceUsage().maxRSS*1024};
    await writeGzip(target,result);
    if(phase==='candidates')await freezeJSON(join(ctx.directory,'development-lock.json'),
        {stamp:ctx.stamp,resultSHA256:hash(await readFile(target))});
    console.log('Saved',target,Math.round(result.seconds)+'s; RUN_DIRECTORY='+ctx.directory);
}finally{data.tokenizer.close();}
