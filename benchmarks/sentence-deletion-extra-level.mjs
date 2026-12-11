import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {study, hash, scriptHash, readJSON, readGzip, writeGzip, freezeJSON} from './sentence-deletion-common.mjs';
import {prepareFold} from './preview-prune-data.mjs';
import {buildArms, describePreview, retainedView} from './preview-prune-geometry.mjs';
import {embeddingStage} from './preview-prune-embeddings.mjs';
import {prepareSearch, evaluate} from './window-baseline-search.mjs';

const original = await study();
const dir = join(original.directory, 'all-anchors');
const manifest = await readJSON(join(dir,'manifest.json'));
const selection = await readJSON(join(dir,'exploratory-selection.json'));
assert.ok(selection.secondary);
const development = await readJSON(join(original.directory,'selection.json'));
const level = development.allRecipes[selection.secondary].level;
const methods = original.spec.methods;
const recipes = Object.fromEntries(['unpruned', ...methods.map(m => m+'-'+level)].map(name => [name, development.allRecipes[name]]));
const rules = {...recipes, unpruned:{method:'unpruned'}};
const script = await scriptHash('sentence-deletion-extra-level.mjs');
const ctx = {...original, protocol:{...original.protocol, arms:Object.keys(recipes)}};
await freezeJSON(join(dir,'extra-level-protocol.json'), {stamp:manifest.stamp, selection, recipes,
    rule:'Validate the single development-selected secondary using the original four paired margins. Compare the other four methods at the same development level. Apply every rule to all semantic anchors before deduplication.'});

for (const fold of process.argv.slice(2)) {
    assert.ok(original.spec.folds.slice(1).includes(fold));
    const target = join(dir,'extra-level-'+fold+'.json.gz');
    try {
        const saved = await readGzip(target);
        assert.equal(saved.script,script);
        assert.deepEqual(saved.recipes,recipes);
        assert.deepEqual(saved.stamp,manifest.stamp);
        continue;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const [base, extra] = await Promise.all([
        readGzip(join(original.directory,'features-'+fold+'.json.gz')),
        readGzip(join(dir,'extra-features-'+fold+'.json.gz'))
    ]);
    assert.deepEqual(base.signature.stamp,original.stamp);
    assert.deepEqual(extra.stamp,manifest.stamp);
    const scores = new Map([...base.rows,...extra.rows].map(p => [p.inputHash,p.units]));
    const data = await prepareFold(original.parent,fold);
    try {
        const geometry = [];
        for (const item of data.items) {
            const existing = new Map(item.previews.map(p => [p.coreIndex,p]));
            item.previews = [];
            for (const [index,c] of item.doc.chunks.entries()) {
                if (c.layout !== 'semantic') continue;
                const p = existing.get(index) ?? describePreview(original.parent,item,index,data.tokenizer,data.selector);
                if (!p.reason) {
                    const measured = scores.get(p.inputHash);
                    assert.deepEqual(p.units.map(u => u.key),measured.map(u => u.key));
                    p.units.forEach((u,i) => Object.assign(u,measured[i]));
                }
                item.previews.push(p);
            }
            item.windows = buildArms(item,rules,data.tokenizer);
            const retention = {};
            for (const [name, decisions] of Object.entries(item.windows.retention)) {
                retention[name] = decisions.map((decision,i) => {
                    const p = item.previews[i], kept = new Set(decision.kept);
                    const units = p.reason ? [] : p.units;
                    const dropped = units.filter(u => !kept.has(u.key));
                    const length = p.window.ids.length;
                    const after = dropped.length ? 2+data.selector.encode(retainedView(p,kept,data.tokenizer.countTokens).text).length : length;
                    assert.ok(after <= length);
                    return {core:p.coreIndex,reason:p.reason,original:length,after,available:units.reduce((n,u) => n+u.length,0),
                        units:units.length,removed:dropped.length,removedPieces:dropped.reduce((n,u) => n+u.length,0)};
                });
            }
            geometry.push({source:item.source.id,domain:item.spec.domain,retention});
        }
        const geometryPath = join(dir,'extra-level-geometry-'+fold+'.json.gz');
        await writeGzip(geometryPath,geometry);
        const embedding = await embeddingStage(original,data.items,data.tokenizer,'extra-level-'+fold);
        for (const item of data.items) item.search = await prepareSearch(ctx,item,data.tokenizer.countTokens);
        const runs = await evaluate(ctx,data.items,fold,data.tokenizer);
        const reference = await readGzip(join(original.parent.referenceDirectory,'results-'+fold+'.json.gz'));
        for (const run of runs) {
            const other = reference.runs.find(r => r.composition === run.composition);
            assert.equal(run.questions.length,other.questions.length);
            for (const [i,q] of run.questions.entries()) {
                assert.equal(q.id,other.questions[i].id);
                for (const mode of ['dense','default']) {
                    const signature = (r,ids) => ids.map(id => [r.views[id].source,r.views[id].raw,r.views[id].text]);
                    assert.deepEqual(signature(run,q.hits['unpruned/'+mode]),signature(other,other.questions[i].hits['semantic/'+mode]));
                    assert.ok(q.scores['unpruned/'+mode].every((v,j) => Math.abs(v-other.questions[i].scores['semantic/'+mode][j])<1e-10));
                }
            }
        }
        await writeGzip(target,{stamp:manifest.stamp,script,fold,recipes,runs,embedding,geometrySHA256:hash(await readFile(geometryPath))});
        console.log('Saved higher-removal validation',fold);
    } finally { data.tokenizer.close(); }
}
