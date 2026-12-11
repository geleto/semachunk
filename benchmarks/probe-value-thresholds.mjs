// Separate development screen: vector-contribution scores have a larger scale.
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sourceSpans} from '../src/citations.js';
import {context,here,readJSON,readGzip,writeGzip,freezeJSON,hash} from './attention-refine-common.mjs';
import {prepare,attach} from './attention-refine-data.mjs';
import {buildArms,finalists} from './attention-refine-recipes.mjs';
import {cosineScores,embeddingStage} from './preview-prune-embeddings.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';

const [fold='development',phase='candidates']=process.argv.slice(2),base=await context();
const extension={version:1,date:'2026-12-02',thresholds:[1.5,2,4,8],weights:[[.5,.5,0],[0,0,1]],
    reason:'Development score distribution has median 3.46 for the mean vector contribution, versus .83 for raw attention. Initial thresholds .25 through 1.5 mainly test light pruning.',
    selection:'Development dense complete@5, then complete@1 within .15pp, then lower threshold and symmetric mean. Validate only if a cutoff above 1.5 beats unpruned and the best 1.5 control by more than .15pp complete@5, with <=.5pp first-hit loss. Otherwise stop this screen.',
    limits:'No new features/model calls. Same frozen inputs, core, geometry, embedding provider, renderer and grader as the parent. Additional embeddings allowlisted before calls. No validation-based selection.'};
const protocol={...base.protocol,extension};
const stamp={parent:base.stamp,protocolHash:hash(JSON.stringify(protocol)),codeHash:hash((await readFile(fileURLToPath(import.meta.url),'utf8')).replaceAll('\r\n','\n'))};
const directory=join(here,'.cache/value-threshold-probe',hash(JSON.stringify(stamp)).slice(0,20));
await mkdir(directory,{recursive:true});
await freezeJSON(join(directory,'manifest.json'),{stamp,protocol,parentDirectory:base.directory});
const ctx={...base,directory,stamp,protocol};
console.log('RUN_DIRECTORY='+directory);
assert.ok(protocol.folds.includes(fold));assert.ok(phase==='final'||fold==='development'&&phase==='candidates');
const target=join(directory,`results-${fold}-${phase}.json.gz`);
try{assert.deepEqual((await readGzip(target)).stamp,stamp);console.log('Cached',target);process.exit(0);}
catch(e){if(e.code!=='ENOENT')throw e;}
const data=await prepare(ctx,fold),started=performance.now();
try {
    const features=await attach(base,data,fold); // Exact same input hashes and model; reuse only statistics.
    const audit=await readJSON(join(base.directory,'drift-audit.json'));assert.ok(audit.passed);
    const units=await cosineScores(ctx,data,fold);
    let recipes={unpruned:{method:'unpruned',cost:0},current:{method:'current',threshold:.5,cost:1},
        drop:{method:'drop',cost:0},cosine:{method:'cosine',threshold:.5,cost:.5}};
    if(phase==='candidates') {
        for(const [i,weights] of extension.weights.entries())for(const threshold of extension.thresholds)
            recipes[`vector-${i}-${threshold}`]={method:'feature',family:'vvector',feature:'vvector',pool:'last1',weights,threshold,cost:3};
    } else {
        const s=await readJSON(join(directory,'selection.json'));assert.deepEqual(s.stamp,stamp);assert.ok(s.advance);
        assert.equal(s.developmentSHA256,hash(await readFile(join(directory,'results-development-candidates.json.gz'))));
        recipes=finalists(protocol,s,data.items.flatMap(i=>i.previews));
    }
    for(const item of data.items)item.windows=buildArms(item,recipes,data.tokenizer);
    const geometry=data.items.map(item=>({source:item.source.id,domain:item.spec.domain,retention:item.windows.retention,
        arms:Object.fromEntries(Object.entries(item.windows.arms).map(([name,ws])=>[name,ws.map(w=>({text:w.text,raw:sourceSpans(w),
            ranges:w.ranges,tokens:w.tokens,input:w.input,coreIndex:w.coreIndex}))]))}));
    const geometryPath=join(directory,`geometry-${fold}-${phase}.json.gz`);await writeGzip(geometryPath,geometry);
    const windows=await embeddingStage(ctx,data.items,data.tokenizer,fold+'-'+phase);
    const active={...ctx,protocol:{...protocol,arms:Object.keys(recipes)}};
    for(const item of data.items)item.search=await prepareSearch(active,item,data.tokenizer.countTokens);
    const runs=await evaluate(active,data.items,fold,data.tokenizer);
    const old=await readGzip(join(base.priorDirectory,`results-${fold}-${fold==='development'?'candidates':'final'}.json.gz`));
    for(const run of runs) {
        const prior=old.runs.find(r=>r.composition===run.composition);assert.equal(run.questions.length,prior.questions.length);
        for(const [i,q] of run.questions.entries())for(const [name,before] of [['unpruned','unpruned'],['current','attention-t0p5']])for(const mode of ['dense','default']) {
            const p=prior.questions[i];assert.equal(q.id,p.id);assert.equal(q.source,p.source);
            const signature=(r,indices)=>indices.map(j=>[r.views[j].source,r.views[j].raw,r.views[j].text]);
            assert.deepEqual(signature(run,q.hits[name+'/'+mode]),signature(prior,p.hits[before+'/'+mode]));
            assert.ok(q.scores[name+'/'+mode].every((s,j)=>Math.abs(s-p.scores[before+'/'+mode][j])<1e-10));
        }
    }
    await writeGzip(target,{stamp,fold,phase,recipes,census:data.census,featureStats:features,featuresReusedFrom:base.directory,
        featureFileSHA256:hash(await readFile(join(base.directory,'features-'+fold+'.json.gz'))),embeddingStages:[units,windows],
        geometrySHA256:hash(await readFile(geometryPath)),runs,seconds:(performance.now()-started)/1000,peakRss:process.resourceUsage().maxRSS*1024});
    console.log('Saved',target,Math.round((performance.now()-started)/1000)+'s');
}finally{data.tokenizer.close();}
