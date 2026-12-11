// Descriptive reference curves; never change the already frozen nominees.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {context,recipes,hash,readJSON,readGzip,writeGzip,freezeJSON} from './context-reweight-common.mjs';
import {prepare} from './attention-context-data.mjs';
import {evaluate} from './attention-context-adapter.mjs';
import {prepareAdapter} from './context-reweight-adapter.mjs';
import {embedWindows} from './context-reweight-embeddings.mjs';

const ctx=await context(),fold=process.argv[2];
assert.ok(ctx.protocol.folds.includes(fold)&&fold!=='development');
const arms=Object.fromEntries(Object.entries(recipes(ctx.protocol)).filter(([,r])=>r.selector==='all'));
const codeSHA256=hash(await readFile(new URL(import.meta.url)));
const selectionSHA256=hash(await readFile(join(ctx.directory,'selection.json')));
const manifest={stamp:ctx.stamp,codeSHA256,selectionSHA256,recipes:arms,allowNewTokens:0,
    status:'Descriptive follow-up curves, not a new selection or confirmation test.',
    timing:'Requested methods include weighted core plus joint embedding. Dense/default development both nominated joint-only, so add all ungated weight values to show the weighted comparison on validation too. Added after seeing confirmation/fresh results for the original finalists, before inspecting these additional arms. Nominees and promotion rules remain frozen.'};
await freezeJSON(join(ctx.directory,'reference-curves-manifest.json'),manifest);
const target=join(ctx.directory,'references-'+fold+'.json.gz');
try{
    const saved=await readGzip(target);assert.deepEqual(saved.manifest,manifest);
    console.log('Completed',target);process.exit(0);
}catch(e){if(e.code!=='ENOENT')throw e;}
// Selected arms already required every joint/reader input in this curve.
assert.deepEqual((await readGzip(join(ctx.directory,'final-'+fold+'.json.gz'))).stamp,ctx.stamp);
const started=performance.now(),{items,tokenizer}=await prepare(ctx,fold);
try{
    for(const item of items)item.adapter=await prepareAdapter(ctx,item,tokenizer.countTokens,{},arms);
    let priorAllowances=0;
    for(const name of await readdir(ctx.directory))if(name.startsWith('budget-')&&name.endsWith('.json'))
        priorAllowances+=(await readJSON(join(ctx.directory,name))).allowance;
    // Existing allowances exhaust this diagnostic's ceiling: any new miss
    // therefore fails at the census, before constructing a provider request.
    const noNew={...ctx,protocol:{...ctx.protocol,embedding:{...ctx.protocol.embedding,hardTokenCeiling:priorAllowances}}};
    const embeddings=await embedWindows(noNew,items,tokenizer,'references-'+fold);
    assert.equal(embeddings.stats.apiRequests,0);
    for(const item of items)item.adapter.finish();
    const runs=[await evaluate(ctx,items,fold,tokenizer.countTokens,
        Object.fromEntries(Object.entries(arms).map(([n,r])=>[n,{keep:r}])),{parity:true})];
    await writeGzip(target,{manifest,stamp:ctx.stamp,fold,runs,recipes:arms,parity:true,embeddings,
        seconds:(performance.now()-started)/1000,peakRss:process.resourceUsage().maxRSS*1024});
    console.log('Saved',target,Math.round((performance.now()-started)/1000)+'s');
}finally{tokenizer.close();}
