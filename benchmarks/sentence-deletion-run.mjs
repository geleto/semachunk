import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sourceSpans} from '../src/citations.js';
import {prepareFold} from './preview-prune-data.mjs';
import {retainedView} from './preview-prune-geometry.mjs';
import {embeddingStage} from './preview-prune-embeddings.mjs';
import {audit} from './window-baseline-embeddings.mjs';
import {prepareSearch,evaluate} from './window-baseline-search.mjs';
import {study, hash, scriptHash, readJSON, readGzip, writeGzip, freezeJSON} from './sentence-deletion-common.mjs';

const [fold='development', phase='simple'] = process.argv.slice(2);
const ctx = await study();
assert.ok(ctx.spec.folds.includes(fold) && (fold==='development' ? ['simple','effects'].includes(phase) : phase==='final'));
const script = await scriptHash('sentence-deletion-run.mjs');
const target = join(ctx.directory, 'results-'+fold+'-'+phase+'.json.gz');
let saved;
try { saved = await readGzip(target); } catch (e) { if (e.code!=='ENOENT') throw e; }
if (saved) {
    assert.deepEqual(saved.stamp, ctx.stamp); assert.equal(saved.script,script);
    console.log('Cached',target); process.exit(0);
}
const inputPath = join(ctx.directory,'inputs-'+fold+'.json.gz');
const inputs = await readGzip(inputPath);
assert.deepEqual(inputs.stamp,ctx.stamp);
const rows = phase==='simple' ? inputs.rows.map(p=>({...p,units:p.candidates.map(u=>({
    key:u.key,mass:u.mass,length:u.end-u.start}))})) : (await (async()=>{
    const features = await readGzip(join(ctx.directory,'features-'+fold+'.json.gz'));
    assert.deepEqual(features.signature.stamp,ctx.stamp);
    assert.equal(features.inputSHA256, hash(await readFile(inputPath)));
    return features.rows;
})());
const byHash = new Map(rows.map(r=>[r.inputHash,r]));
const methods = phase==='simple' ? ['mass','length'] : ['update','mask','delete'];

function closestCutoff(units, method, target) {
    const sorted = [...units].sort((a,b)=>a[method]-b[method]);
    assert.ok(sorted.length && sorted.every(u=>Number.isFinite(u[method]) && u[method]>=0));
    let best = 0, bestError = target, removed = 0;
    for (let i=0; i<sorted.length;) {
        const score = sorted[i][method];
        while (i<sorted.length && sorted[i][method]===score) removed+=sorted[i++].length;
        const error = Math.abs(removed-target);
        if (error < bestError) {
            bestError = error;
            best = i<sorted.length ? sorted[i][method] : score+Math.max(1e-12,score*1e-12);
        }
    }
    return best;
}

let recipes;
if (fold === 'development') {
    recipes = {unpruned:{method:'keep'}};
    const units = rows.flatMap(r=>r.units);
    for (const [level, cutoff] of ctx.spec.massThresholds.entries()) {
        const targetWordPieces = units.reduce((n,u)=>n+(u.mass<cutoff?u.length:0),0);
        for (const method of methods) {
            recipes[method+'-'+level] = {method,level,threshold:method==='mass'?cutoff:closestCutoff(units,method,targetWordPieces)};
        }
    }
    await freezeJSON(join(ctx.directory,'thresholds-'+phase+'.json'),{stamp:ctx.stamp,recipes});
} else {
    const selection = await readJSON(join(ctx.directory,'selection.json'));
    assert.deepEqual(selection.stamp,ctx.stamp);
    for (const [stage,sha] of Object.entries(selection.developmentSHA256))
        assert.equal(hash(await readFile(join(ctx.directory,'results-development-'+stage+'.json.gz'))),sha);
    recipes = selection.recipes;
}

const started = performance.now();
const data = await prepareFold(ctx.parent,fold);
try {
    // Source, core, question and vector hashes must match the previously frozen study.
    const baselineData = await readJSON(join(ctx.parent.directory,'data-'+fold+'.json'));
    assert.deepEqual(baselineData,await readJSON(join(ctx.parent.parentDirectory,'data-'+fold+'.json')));
    if (fold==='development') await audit(ctx,data.items,data.tokenizer);
    else assert.ok((await readJSON(join(ctx.directory,'drift-audit.json'))).passed);
    const geometry = [];
    for (const item of data.items) {
        const own = new Map(item.doc.index.embeddings), windows = new Map(), arms = {}, retention = {};
        const metadata = item.previews.map(p=>{
            if (p.reason) return {p,cache:new Map()};
            const row = byHash.get(p.inputHash); assert.ok(row);
            assert.deepEqual(row.units.map(u=>u.key),p.units.map(u=>u.key));
            return {p,units:row.units,available:row.units.reduce((n,u)=>n+u.length,0),cache:new Map()};
        });
        for (const [name,rule] of Object.entries(recipes)) {
            const seen = new Set(); arms[name]=[]; retention[name]=[];
            for (const {p,units,available,cache} of metadata) {
                const dropped = !p.reason && rule.method!=='keep' ? units.filter(u=>u[rule.method]<rule.threshold) : [];
                const drop = new Set(dropped.map(u=>u.key));
                const key = [...drop].join(',');
                if (!cache.has(key)) {
                    const original = p.window.ids.length;
                    const view = drop.size ? retainedView(p,new Set(p.units.filter(u=>!drop.has(u.key)).map(u=>u.key)),data.tokenizer.countTokens) : p.view;
                    const after = drop.size ? 2+data.selector.encode(view.text).length : original;
                    assert.ok(!drop.size || (after<=original && view.text.includes(p.core.text)));
                    const raw = sourceSpans(view);
                    cache.set(key,{view,raw,after,tokens:data.tokenizer.countTokens(view.text)});
                }
                const {view,raw,after,tokens} = cache.get(key);
                retention[name].push({core:p.coreIndex,reason:p.reason,original:p.window.ids.length,after,
                    available:available??0,units:units?.length??0,removed:drop.size,removedPieces:dropped.reduce((n,u)=>n+u.length,0)});
                const signature = JSON.stringify(raw);
                if (seen.has(signature)) continue;
                seen.add(signature);
                if (!windows.has(view.text)) windows.set(view.text,{text:view.text,vector:own.get(view.text),source:item.source.id,chunk:p.coreIndex,key:name});
                arms[name].push({...view,coreIndex:p.coreIndex,tokens,embedding:windows.get(view.text),ranges:item.canonical(raw),input:hash(view.text)});
            }
        }
        item.windows = {windows,arms,retention};
        geometry.push({source:item.source.id,domain:item.spec.domain,retention});
    }
    const geometryPath = join(ctx.directory,'geometry-'+fold+'-'+phase+'.json.gz');
    await writeGzip(geometryPath,geometry);
    const active = {...ctx, protocol:{...ctx.protocol,arms:Object.keys(recipes)}};
    const embedding = await embeddingStage(ctx,data.items,data.tokenizer,fold+'-'+phase);
    for (const item of data.items) item.search=await prepareSearch(active,item,data.tokenizer.countTokens);
    const runs=await evaluate(active,data.items,fold,data.tokenizer);
    const historical=await readGzip(join(ctx.parent.referenceDirectory,'results-'+fold+'.json.gz'));
    for (const run of runs) {
        const old=historical.runs.find(r=>r.composition===run.composition);
        assert.equal(run.questions.length,old.questions.length);
        for (const [i,q] of run.questions.entries()) {
            const before=old.questions[i]; assert.equal(q.id,before.id); assert.equal(q.source,before.source);
            const signature=(r,ids)=>ids.map(id=>[r.views[id].source,r.views[id].raw,r.views[id].text]);
            for (const mode of ['dense','default']) {
                assert.deepEqual(signature(run,q.hits['unpruned/'+mode]),signature(old,before.hits['semantic/'+mode]));
                assert.ok(q.scores['unpruned/'+mode].every((v,j)=>Math.abs(v-before.scores['semantic/'+mode][j])<1e-10));
            }
        }
    }
    await writeGzip(target,{stamp:ctx.stamp,script,fold,phase,recipes,runs,embedding,
        geometrySHA256:hash(await readFile(geometryPath)),seconds:(performance.now()-started)/1000});
    console.log('Saved',target,Math.round((performance.now()-started)/1000)+'s');
} finally { data.tokenizer.close(); }
