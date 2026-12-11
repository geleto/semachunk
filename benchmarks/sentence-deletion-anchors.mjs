import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sourceSpans} from '../src/citations.js';
import {study, here, hash, readJSON, readGzip, writeGzip, freezeJSON, scriptHash} from './sentence-deletion-common.mjs';
import {prepareFold} from './preview-prune-data.mjs';
import {buildArms, describePreview, locateCore, retainedView} from './preview-prune-geometry.mjs';
import {embeddingStage} from './preview-prune-embeddings.mjs';
import {prepareSearch, evaluate} from './window-baseline-search.mjs';

const [action, ...folds] = process.argv.slice(2);
const parent = await study();
const correction = await readJSON(join(here, 'sentence-deletion-anchors-protocol.json'));
assert.equal(correction.parent, parent.fingerprint);
assert.ok(['inputs', 'evaluate'].includes(action) && folds.length && folds.every(f => parent.spec.folds.includes(f)));
const directory = join(parent.directory, 'all-anchors');
await mkdir(directory, {recursive:true});
const stamp = {...parent.stamp, anchorCorrection:hash(JSON.stringify(correction))};
const ctx = {...parent, stamp, directory};
const script = await scriptHash('sentence-deletion-anchors.mjs');
await freezeJSON(join(directory, 'manifest.json'), {stamp, spec:parent.spec, correction});

function allPreviews(item, data) {
    const first = new Map(item.previews.map(p => [p.coreIndex, p]));
    const spans = new Set(item.previews.map(p => JSON.stringify(sourceSpans(p.view))));
    const previews = [];
    for (const [index, chunk] of item.doc.chunks.entries()) {
        if (chunk.layout !== 'semantic') continue;
        const existing = first.get(index);
        const p = existing ?? describePreview(parent.parent, item, index, data.tokenizer, data.selector);
        assert.ok(spans.has(JSON.stringify(sourceSpans(p.view))));
        previews.push({p, additional:!existing});
    }
    return previews;
}

function scoreInput(p, data) {
    const {selector, tokenizer} = data;
    const ids = p.window.ids;
    const tokenPosition = (text, at) => 1 + selector.encode(text.slice(0, at)).length;
    const coreStart = tokenPosition(p.view.text, p.coreRange.start);
    const core = selector.encode(p.core.text);
    assert.deepEqual(ids.slice(coreStart, coreStart + core.length), core);
    const coreGroups = p.coreUnits.map(key => p.window.groups[key]);
    const candidates = p.units.map(u => {
        const start = tokenPosition(p.view.text, u.start);
        const pieces = selector.encode(u.text);
        const end = start + pieces.length;
        assert.deepEqual(ids.slice(start, end), pieces);
        const kept = new Set(p.units.filter(s => s.key !== u.key).map(s => s.key));
        const view = retainedView(p, kept, tokenizer.countTokens);
        const after = selector.tokenizer.encode(view.text, {add_special_tokens:true});
        const coreAt = tokenPosition(view.text, locateCore(view, p.core).start);
        assert.deepEqual(after.slice(coreAt, coreAt + core.length), core);
        const simple = [...ids.slice(0, start), ...ids.slice(end)];
        return {key:u.key, start, end, coreAt, scored:p.window.groups[u.key],
            ...(simple.length === after.length && simple.every((v,i) => v === after[i]) ? {} : {after})};
    });
    return {source:p.source, coreIndex:p.coreIndex, inputHash:p.inputHash, ids, coreStart, coreEnd:coreStart+core.length,
        coreGroups, coreScored:coreGroups.flat().sort((a,b) => a-b), candidates};
}

async function extraInputs(fold, data) {
    const rows = [], controls = [], counts = {all:0, additional:0, eligibleAdditional:0};
    const frozen = await readGzip(join(parent.directory, 'inputs-'+fold+'.json.gz'));
    const old = new Map(frozen.rows.map(p => [p.inputHash, p]));
    for (const item of data.items) for (const {p, additional} of allPreviews(item, data)) {
        counts.all++;
        if (additional) counts.additional++;
        if (p.reason) continue;
        if (additional) {
            counts.eligibleAdditional++;
            assert.ok(!old.has(p.inputHash));
            rows.push(scoreInput(p, data));
        } else if (controls.length < 3) {
            const control = scoreInput(p, data), reference = old.get(p.inputHash);
            assert.deepEqual(control.ids, reference.ids);
            controls.push({...control, expectedMass:reference.candidates.map(u => u.mass)});
        }
    }
    await writeGzip(join(directory, 'extra-inputs-'+fold+'.json.gz'), {stamp, script, fold, rows, controls, counts});
    console.log(fold, 'additional score inputs', JSON.stringify(counts), 'candidates',
        rows.reduce((sum,p) => sum+p.candidates.length, 0));
}

async function evaluateAnchors(fold, phase, data, oldRows, added, selection) {
    const original = await readGzip(join(parent.directory, 'results-'+fold+'-'+phase+'.json.gz'));
    const recipes = original.recipes;
    if (fold !== 'development') assert.deepEqual(recipes, selection.recipes);
    const rules = Object.fromEntries(Object.entries(recipes).map(([name,r]) =>
        [name, r.method === 'keep' ? {method:'unpruned'} : r]));
    const features = new Map([...oldRows, ...added.rows].map(row => [row.inputHash, row.units]));
    const geometry = [];
    for (const item of data.items) {
        // Every core is still present here. buildArms deduplicates only its rendered outputs.
        for (const p of item.previews) if (!p.reason) {
            const units = features.get(p.inputHash);
            assert.deepEqual(p.units.map(u => u.key), units.map(u => u.key));
            p.units.forEach((u,i) => Object.assign(u, units[i]));
        }
        const windows = buildArms(item, rules, data.tokenizer);
        const retention = {};
        for (const [name, rows] of Object.entries(windows.retention)) {
            retention[name] = rows.map((r, i) => {
                const p = item.previews[i];
                const kept = new Set(r.kept);
                const units = p.reason ? [] : p.units;
                const drop = units.filter(u => !kept.has(u.key));
                const available = units.reduce((sum,u) => sum+u.length, 0);
                const removedPieces = drop.reduce((sum,u) => sum+u.length, 0);
                const original = p.window.ids.length;
                let after = original;
                if (drop.length) {
                    const view = retainedView(p, kept, data.tokenizer.countTokens);
                    after = 2 + data.selector.encode(view.text).length;
                    assert.ok(after <= original);
                }
                return {core:p.coreIndex, reason:p.reason, original, after, available, units:units.length,
                    removed:drop.length, removedPieces};
            });
        }
        item.windows = windows;
        geometry.push({source:item.source.id, domain:item.spec.domain, retention,
            distinct:Object.fromEntries(Object.entries(windows.arms).map(([name,ws]) => [name,ws.length]))});
    }
    const label = fold+'-'+phase;
    const geometryPath = join(directory,'geometry-'+label+'.json.gz');
    await writeGzip(geometryPath, geometry);
    // Share the parent study's embedding allowance and vector cache across both analyses.
    const embedding = await embeddingStage(parent, data.items, data.tokenizer, 'all-anchors-'+label);
    const active = {...ctx, protocol:{...ctx.protocol, arms:Object.keys(recipes)}};
    for (const item of data.items) item.search = await prepareSearch(active,item,data.tokenizer.countTokens);
    const runs = await evaluate(active,data.items,fold,data.tokenizer);
    for (const run of runs) {
        const old = original.runs.find(r => r.composition === run.composition);
        assert.equal(run.questions.length,old.questions.length);
        const signature = (r,ids) => ids.map(i => [r.views[i].source, r.views[i].raw, r.views[i].text]);
        for (const [i,q] of run.questions.entries()) {
            const previous = old.questions[i];
            assert.equal(q.id,previous.id);
            for (const mode of ['dense','default']) {
                const key = 'unpruned/'+mode;
                assert.deepEqual(signature(run,q.hits[key]),signature(old,previous.hits[key]));
                assert.ok(q.scores[key].every((v,j) => Math.abs(v-previous.scores[key][j]) < 1e-10));
            }
        }
    }
    const path=join(directory,'results-'+label+'.json.gz');
    await writeGzip(path,{stamp,script,fold,phase,recipes,runs,embedding,geometrySHA256:hash(await readFile(geometryPath))});
    console.log('Saved corrected retrieval',label);
}

for (const fold of folds) {
    const phases = fold === 'development' ? ['simple','effects'] : ['final'];
    const outputs = action === 'inputs' ? ['extra-inputs-'+fold] : phases.map(phase => 'results-'+fold+'-'+phase);
    const completed = new Set();
    for (const name of outputs) {
        try {
            const saved = await readGzip(join(directory,name+'.json.gz'));
            assert.deepEqual(saved.stamp,stamp);
            assert.equal(saved.script,script);
            completed.add(name);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (completed.size === outputs.length) continue;
    const data = await prepareFold(parent.parent,fold);
    try {
        if (action === 'inputs') {
            await extraInputs(fold,data);
        } else {
            const old = await readGzip(join(parent.directory,'features-'+fold+'.json.gz'));
            const additional = await readGzip(join(directory,'extra-features-'+fold+'.json.gz'));
            const selection = await readJSON(join(parent.directory,'selection.json'));
            assert.deepEqual(old.signature.stamp,parent.stamp);
            assert.deepEqual(additional.stamp,stamp);
            assert.equal(additional.inputSHA256,hash(await readFile(join(directory,'extra-inputs-'+fold+'.json.gz'))));
            for (const item of data.items) item.previews = allPreviews(item,data).map(x => x.p);
            for (const phase of phases) if (!completed.has('results-'+fold+'-'+phase))
                await evaluateAnchors(fold,phase,data,old.rows,additional,selection);
        }
    } finally { data.tokenizer.close(); }
}
