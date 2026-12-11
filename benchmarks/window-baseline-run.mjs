import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {context,hash,readJSON,readGzip,writeGzip,freezeJSON} from './window-baseline-common.mjs';
import {prepare} from './attention-context-data.mjs';
import {buildGeometry,serializeGeometry} from './window-baseline-geometry.mjs';
import {embedWindows,audit} from './window-baseline-embeddings.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';

const [fold='development',phase='run']=process.argv.slice(2),ctx=await context();
assert.ok(ctx.protocol.folds.includes(fold));assert.ok(['run','census'].includes(phase));
const target=join(ctx.directory,'results-'+fold+'.json.gz');
if(phase==='run') {
    try{assert.deepEqual((await readGzip(target)).stamp,ctx.stamp);console.log('Completed',target);process.exit(0);}
    catch(e){if(e.code!=='ENOENT')throw e;}
    if(fold!=='development') {
        const lock=await readJSON(join(ctx.directory,'development-lock.json'));
        assert.deepEqual(lock.stamp,ctx.stamp);
        assert.equal(lock.resultSHA256,hash(await readFile(join(ctx.directory,'results-development.json.gz'))));
    }
}
const started=performance.now(),{items,tokenizer}=await prepare(ctx,fold);
try{
    assert.deepEqual(await readJSON(join(ctx.directory,'data-'+fold+'.json')),
        await readJSON(join(ctx.parentDirectory,'data-'+fold+'.json')),'Historical geometry or query/core vectors changed');
    for(const item of items)item.windows=buildGeometry(ctx,item,tokenizer);
    const geometry=items.map(serializeGeometry),geometryPath=join(ctx.directory,'geometry-'+fold+'.json.gz');
    try{assert.equal(hash(JSON.stringify(await readGzip(geometryPath))),hash(JSON.stringify(geometry)),
        'Window geometry changed since census');}catch(e){
        if(e.code!=='ENOENT')throw e;await writeGzip(geometryPath,geometry);
    }
    const counts=Object.fromEntries(ctx.protocol.arms.map(arm=>[arm,geometry.reduce((s,g)=>s+g.arms[arm].length,0)]));
    const census={sources:items.length,counts,
        originalSemanticCores:geometry.reduce((s,g)=>s+g.originalSemanticCores,0),
        semanticExceptions:geometry.reduce((s,g)=>s+g.exceptions.length,0),
        oversized:geometry.reduce((s,g)=>s+g.exceptions.filter(e=>e.reason==='oversized-core').length,0),
        crossScope:geometry.reduce((s,g)=>s+g.exceptions.filter(e=>e.reason==='cross-scope-core').length,0),
        regions:geometry.reduce((s,g)=>s+g.regions.length,0),
        geometrySHA256:hash(await readFile(geometryPath))};
    await freezeJSON(join(ctx.directory,'census-'+fold+'.json'),census);
    console.log(fold,'geometry',JSON.stringify(census));
    if(phase==='census') {console.log('Census only; no provider calls. RUN_DIRECTORY='+ctx.directory);process.exit(0);}
    if(fold==='development')await audit(ctx,items,tokenizer);
    else assert.ok((await readJSON(join(ctx.directory,'drift-audit.json'))).passed);
    const embeddings=await embedWindows(ctx,items,tokenizer,fold);
    for(const item of items)item.search=await prepareSearch(ctx,item,tokenizer.countTokens);
    const runs=await evaluate(ctx,items,fold,tokenizer);
    const result={stamp:ctx.stamp,fold,census,embeddings,runs,
        seconds:(performance.now()-started)/1000,peakRss:process.resourceUsage().maxRSS*1024};
    await writeGzip(target,result);
    if(fold==='development')await freezeJSON(join(ctx.directory,'development-lock.json'),{
        stamp:ctx.stamp,resultSHA256:hash(await readFile(target)),geometrySHA256:census.geometrySHA256,
        note:'All arms and decisions fixed; no parameter nomination from development.'});
    console.log('Saved',target,Math.round(result.seconds)+'s; RUN_DIRECTORY='+ctx.directory);
}finally{tokenizer.close();}
