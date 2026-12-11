import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {study, here, hash, scriptHash, readJSON, readGzip, writeGzip} from './sentence-deletion-common.mjs';
import {prepareFold} from './preview-prune-data.mjs';
import {locateCore, retainedView} from './preview-prune-geometry.mjs';

const ctx = await study();
const folds = process.argv.slice(2);
assert.ok(folds.length && folds.every(f => ctx.spec.folds.includes(f)));
const script = await scriptHash('sentence-deletion-inputs.mjs');
console.log('STUDY=' + ctx.directory);
for (const fold of folds) {
    const destination = join(ctx.directory, 'inputs-' + fold + '.json.gz');
    let existing;
    try { existing = await readGzip(destination); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (existing) {
        assert.deepEqual(existing.stamp, ctx.stamp);
        assert.equal(existing.script, script);
        console.log('Cached inputs', fold, existing.rows.length);
        continue;
    }
    const data = await prepareFold(ctx.parent, fold);
    try {
        const saved = await readGzip(join(ctx.parent.directory, 'inputs-' + fold + '.json.gz'));
        const features = await readGzip(join(ctx.parent.directory, 'features-' + fold + '.json.gz'));
        assert.equal(saved.inputHash, features.inputHash);
        assert.deepEqual(features.stamp, ctx.parent.stamp);
        const id = row => JSON.stringify([row.source,row.coreIndex]);
        const frozen = new Map(saved.inputs.map(r => [id(r),r]));
        const rowsById = new Map(features.rows.map(r => [id(r),r]));
        const rows = [];
        const {selector, tokenizer} = data;
        for (const item of data.items) for (const p of item.previews) {
            if (p.reason) continue;
            const old = frozen.get(id(p)), attention = rowsById.get(id(p));
            assert.equal(old.inputHash, p.inputHash);
            assert.equal(attention.inputHash, p.inputHash);
            const ids = p.window.ids;
            const offset = (text, at) => 1 + selector.encode(text.slice(0,at)).length;
            const coreStart = offset(p.view.text, p.coreRange.start), coreIds = selector.encode(p.core.text);
            assert.deepEqual(ids.slice(coreStart,coreStart+coreIds.length),coreIds);
            const unitKeys = p.units.map(u => u.key);
            const candidates = p.units.map((u,index) => {
                const pos = offset(p.view.text, u.start), pieces = selector.encode(u.text);
                assert.deepEqual(ids.slice(pos,pos+pieces.length),pieces);
                const kept = new Set(unitKeys); kept.delete(u.key);
                const rendered = retainedView(p, kept, tokenizer.countTokens);
                const after = selector.tokenizer.encode(rendered.text, {add_special_tokens:true});
                const coreAt = offset(rendered.text, locateCore(rendered,p.core).start);
                assert.deepEqual(after.slice(coreAt,coreAt+coreIds.length),coreIds);
                const simple = [...ids.slice(0,pos),...ids.slice(pos+pieces.length)];
                const f = attention.units[index];
                assert.equal(f.key, u.key);
                const forward = Math.max(...f.pairs.map(pair => pair.raw.slice(3).reduce((sum,lr) => sum+lr[0],0)/3));
                return {key:u.key, start:pos, end:pos+pieces.length, coreAt,
                    mass:forward*p.window.groups[u.key].length/ids.length,
                    ...(simple.length===after.length && simple.every((v,i)=>v===after[i]) ? {} : {after})};
            });
            rows.push({source:item.source.id,coreIndex:p.coreIndex,inputHash:p.inputHash,ids,coreStart,
                coreEnd:coreStart+coreIds.length,coreScored:p.coreUnits.flatMap(k=>p.window.groups[k]).sort((a,b)=>a-b),candidates});
        }
        assert.equal(rows.length, features.rows.length);
        await writeGzip(destination,{stamp:ctx.stamp,script,fold,rows,priorInputHash:saved.inputHash});
        console.log('Saved score inputs',fold,rows.length,'windows', rows.reduce((n,p)=>n+p.candidates.length,0),'units');
    } finally { data.tokenizer.close(); }
}
