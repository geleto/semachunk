import assert from 'node:assert/strict';
import {mkdir, readFile, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {study, here, hash, scriptHash, readJSON, readGzip, writeGzip, freezeJSON} from './sentence-deletion-common.mjs';
import {prepareFold} from './preview-prune-data.mjs';
import {buildArms, describePreview, retainedView} from './preview-prune-geometry.mjs';
import {embeddingStage} from './preview-prune-embeddings.mjs';
import {prepareSearch, evaluate} from './window-baseline-search.mjs';

const parent = await study();
const allAnchors = join(parent.directory, 'all-anchors');
const protocol = await readJSON(join(here, 'physical-deletion-thresholds.json'));
const originalManifest = await readJSON(join(allAnchors, 'manifest.json'));
const originalSelection = await readJSON(join(parent.directory, 'selection.json'));
assert.equal(parent.fingerprint, protocol.parent);
assert.equal(originalSelection.allRecipes['delete-1'].threshold, protocol.controlThreshold);
assert.equal(originalSelection.allRecipes['delete-2'].threshold, protocol.thresholds.at(-1));
const directory = join(allAnchors, 'physical-thresholds');
await mkdir(directory, {recursive:true});
const thresholds = [protocol.controlThreshold, ...protocol.thresholds];
assert.deepEqual(thresholds, [...new Set(thresholds)].sort((a,b) => a-b));
const rules = {unpruned:{method:'unpruned'}, ...Object.fromEntries(
    thresholds.map(threshold => [String(threshold), {method:'delete', threshold}]))};
const stamp = {parent:originalManifest.stamp, protocol:hash(JSON.stringify(protocol)),
    script:await scriptHash('physical-deletion-thresholds.mjs')};
await freezeJSON(join(directory,'manifest.json'), {stamp,protocol,rules});
const search = {...parent, protocol:{...parent.protocol, arms:Object.keys(rules)}};

function restoreAnchors(item, data, scores) {
    const existing = new Map(item.previews.map(p => [p.coreIndex,p]));
    const anchors = [];
    for (const [index,chunk] of item.doc.chunks.entries()) {
        if (chunk.layout !== 'semantic') continue;
        const p = existing.get(index) ?? describePreview(parent.parent,item,index,data.tokenizer,data.selector);
        if (!p.reason) {
            const units = scores.get(p.inputHash);
            assert.deepEqual(p.units.map(u => u.key),units.map(u => u.key));
            p.units.forEach((u,i) => {
                u.delete = units[i].delete;
                u.length = units[i].length;
            });
        }
        anchors.push(p);
    }
    item.previews = anchors;
}

function measure(item, data) {
    const stats = {};
    const anchors = item.previews.map(p => {
        const units = p.reason ? [] : p.units;
        return {p, units, available:units.reduce((n,u) => n+u.length,0), sizes:new Map()};
    });
    for (const [name,decisions] of Object.entries(item.windows.retention)) {
        const row = {anchors:anchors.length, eligible:0, keepAll:0, partial:0, dropAll:0, original:0, available:0,
            freed:0, before:0, after:0, removedUnits:0};
        for (const [i,decision] of decisions.entries()) {
            const {p, units, available, sizes} = anchors[i];
            assert.equal(decision.coreIndex,p.coreIndex);
            const original = p.window.ids.length;
            row.original += original;
            if (p.reason) continue;
            row.eligible++;
            row.available += available;
            const kept = new Set(decision.kept);
            const dropped = units.filter(u => !kept.has(u.key));
            assert.deepEqual(dropped.map(u => u.key), units.filter(u => u.delete < (rules[name].threshold ?? 0)).map(u => u.key));
            if (!dropped.length) {
                row.keepAll++;
                continue;
            }
            if (dropped.length === units.length) row.dropAll++;
            else row.partial++;
            row.removedUnits += dropped.length;
            for (const u of dropped) {
                if (u.end <= p.coreRange.start) row.before += u.length;
                else { assert.ok(u.start >= p.coreRange.end); row.after += u.length; }
            }
            const key = decision.kept.join(',');
            if (!sizes.has(key)) {
                const view = retainedView(p,kept,data.tokenizer.countTokens);
                sizes.set(key,2+data.selector.encode(view.text).length);
            }
            const freed = original-sizes.get(key);
            assert.ok(freed >= 0);
            row.freed += freed;
        }
        stats[name] = row;
    }
    return {source:item.source.id, domain:item.spec.domain, stats};
}

function checkReplay(current, old, pairs) {
    const signature = (run,ids) => ids.map(id => {
        const v=run.views[id];
        return [v.source,v.raw,v.text];
    });
    for (const run of current) {
        const previous = old.find(r => r.composition === run.composition);
        assert.equal(run.questions.length,previous.questions.length);
        for (const [i,q] of run.questions.entries()) {
            const other = previous.questions[i];
            assert.equal(q.id,other.id);
            assert.equal(q.source,other.source);
            for (const [name,control] of pairs) for (const mode of ['dense','default']) {
                const k = name+'/'+mode, prior = control+'/'+mode;
                assert.deepEqual(signature(run,q.hits[k]),signature(previous,other.hits[prior]));
                assert.ok(q.scores[k].every((v,j) => Math.abs(v-other.scores[prior][j]) < 1e-10));
            }
        }
    }
}

for (const fold of process.argv.slice(2)) {
    assert.ok(parent.spec.folds.includes(fold));
    const target = join(directory,'results-'+fold+'.json.gz');
    try {
        const cached = await readGzip(target);
        assert.deepEqual(cached.stamp,stamp);
        continue;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const [base,extra] = await Promise.all([
        readGzip(join(parent.directory,'features-'+fold+'.json.gz')),
        readGzip(join(allAnchors,'extra-features-'+fold+'.json.gz'))
    ]);
    assert.deepEqual(base.signature.stamp,parent.stamp);
    assert.deepEqual(extra.stamp,originalManifest.stamp);
    const scores = new Map([...base.rows,...extra.rows].map(w => [w.inputHash,w.units]));
    const data = await prepareFold(parent.parent,fold);
    try {
        const geometry = [];
        for (const item of data.items) {
            restoreAnchors(item,data,scores);
            item.windows = buildArms(item,rules,data.tokenizer);
            geometry.push(measure(item,data));
        }
        const label = 'physical-sweep-'+stamp.protocol.slice(0,10)+'-'+fold;
        const embedding = await embeddingStage(parent,data.items,data.tokenizer,label);
        for (const item of data.items) item.search = await prepareSearch(search,item,data.tokenizer.countTokens);
        const runs = await evaluate(search,data.items,fold,data.tokenizer);
        const phase = fold === 'development' ? 'effects' : 'final';
        const oldPath = join(allAnchors,'results-'+fold+'-'+phase+'.json.gz');
        const pairs = [['unpruned','unpruned'],[String(protocol.controlThreshold),'delete-1']];
        if (fold === 'development') pairs.push([String(thresholds.at(-1)),'delete-2']);
        checkReplay(runs,(await readGzip(oldPath)).runs,pairs);
        const previousSHA256 = hash(await readFile(oldPath));
        await writeGzip(target+'.tmp',{stamp,fold,rules,runs,geometry,embedding,previousSHA256});
        await rename(target+'.tmp',target);
        console.log('Saved physical deletion threshold sweep',fold);
    } finally { data.tokenizer.close(); }
}
