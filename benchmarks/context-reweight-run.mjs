import assert from 'node:assert/strict';
import {join} from 'node:path';
import {context,recipes as allRecipes,readJSON,readGzip,writeGzip,freezeJSON,hash} from './context-reweight-common.mjs';
import {readFile} from 'node:fs/promises';
import {prepare} from './attention-context-data.mjs';
import {evaluate} from './attention-context-adapter.mjs';
import {thresholdMask,matchedCosineMask,randomMask,maskStats} from './attention-context-gates.mjs';
import {prepareAdapter} from './context-reweight-adapter.mjs';
import {embedWindows,audit} from './context-reweight-embeddings.mjs';

const [fold='development',phase='candidates']=process.argv.slice(2),ctx=await context();
assert.ok(ctx.protocol.folds.includes(fold));assert.ok(['candidates','final'].includes(phase));
assert.ok(phase==='final'||fold==='development');
const target=join(ctx.directory,phase+'-'+fold+'.json.gz');
try{assert.deepEqual((await readGzip(target)).stamp,ctx.stamp);console.log('Already completed',target);process.exit(0);}
catch(e){if(e.code!=='ENOENT')throw e;}
const started=performance.now(),{items,tokenizer}=await prepare(ctx,fold);
try {
    const priorBoundaries=join(ctx.priorDirectory,'boundaries-'+(fold==='development'?'candidates':'final')+'-'+fold+'.json');
    const boundaries=await readJSON(priorBoundaries),calibration=await readJSON(join(ctx.priorDirectory,'calibration.json'));
    const historical=await readJSON(join(ctx.priorDirectory,'data-'+fold+'.json'));
    const current=await readJSON(join(ctx.directory,'data-'+fold+'.json'));assert.deepEqual(current,historical);
    const masks={};
    for(const field of ['attention','cosine'])for(const t of ctx.protocol.dropTargets)
        masks[field+'-d'+Math.round(t*100)]=thresholdMask(boundaries,field,calibration.thresholds[field+'-'+t].threshold);
    let recipes=allRecipes(ctx.protocol),selection;
    if(phase==='final') {
        selection=await readJSON(join(ctx.directory,'selection.json'));assert.deepEqual(selection.stamp,ctx.stamp);
        recipes=Object.fromEntries(selection.finalists.map(n=>[n,selection.recipes[n]]));
        for(const method of ['vector','joint']) {
            const nominee=selection.nominees[method+'-attention'].dense,recipe=selection.recipes[nominee];
            const att=masks[recipe.selector],matched='matched-'+method;
            masks[matched]=matchedCosineMask(boundaries,att);
            recipes[matched]={...recipe,selector:matched};
            for(const seed of ctx.protocol.randomSeeds) {
                const name='random-'+method+'-'+String(seed).padStart(2,'0');
                masks[name]=randomMask(boundaries,att,seed).mask;
                recipes[name]={...recipe,selector:name};
            }
        }
    }
    for(const item of items)item.adapter=await prepareAdapter(ctx,item,tokenizer.countTokens,masks,recipes);
    const actual=items.flatMap(i=>i.adapter.boundaries).sort((a,b)=>a.id.localeCompare(b.id));
    const expected=[...boundaries].sort((a,b)=>a.id.localeCompare(b.id));
    assert.deepEqual(actual.map(b=>[b.id,b.weights,b.cosine]),expected.map(b=>[b.id,b.weights,b.cosine]));
    const metadata={priorBoundarySHA256:hash(await readFile(priorBoundaries)),recipes,
        masks:Object.fromEntries(Object.entries(masks).map(([name,mask])=>[name,maskStats(boundaries,mask,items)]))};
    await freezeJSON(join(ctx.directory,'arms-'+phase+'-'+fold+'.json'),metadata);
    if(fold==='development')await audit(ctx,items,tokenizer);
    else assert.ok((await readJSON(join(ctx.directory,'drift-audit.json'))).passed);
    const embeddings=await embedWindows(ctx,items,tokenizer,phase+'-'+fold);
    for(const item of items)item.adapter.finish();
    const arms=Object.fromEntries(Object.entries(recipes).map(([n,r])=>[n,{keep:r}]));
    const runs=[await evaluate(ctx,items,fold,tokenizer.countTokens,arms,{parity:true})];
    const output={stamp:ctx.stamp,phase,fold,recipes,runs,parity:true,embeddings,
        selectionSHA256:selection?hash(await readFile(join(ctx.directory,'selection.json'))):null,
        seconds:(performance.now()-started)/1000,peakRss:process.resourceUsage().maxRSS*1024,sources:items.length};
    await writeGzip(target,output);
    console.log('Saved',target,Math.round(output.seconds)+'s',Object.keys(recipes).length,'arms');
    console.log('RUN_DIRECTORY='+ctx.directory);
}finally{tokenizer.close();}
