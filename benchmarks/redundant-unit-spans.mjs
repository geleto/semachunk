// Render single-unit deletions with the same citation and token rules as the benchmark.
// The Python diagnostic reads this on stdout and compares each input with the frozen IDs.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {context, here, readJSON} from './attention-refine-common.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';
import {openTokenizer} from './encoder.mjs';
import {locateCore, retainedView} from './preview-prune-geometry.mjs';
import {sliceView} from '../src/citations.js';

const run = await context();
const review = await readJSON(join(here, 'results/2026-12-02-kept-context-review.json'));
assert.equal(run.fingerprint, review.run);
const model = await selectorTokenizer(run.protocol);
const budget = openTokenizer();
const segmenter = new Intl.Segmenter('en', {granularity: 'word'});
const rows = [];
try {
    for (const example of review.cases) {
        const view = {text: example.text, citations: example.citations, sourceId: example.source};
        const {coreRange} = example;
        const core = sliceView(view, coreRange.start, coreRange.end);
        assert.equal(core.text, example.core);
        const units = example.units.map(unit => ({...unit, outside: true}));
        const preview = {view, core, coreRange, units};
        const ids = model.tokenizer.encode(view.text, {add_special_tokens: true});
        const segments = [...segmenter.segment(view.text)];
        const wordGroups = [];
        let first = 1, wordBoundaryJoins = 0;
        for (let index = 0; index < segments.length; index++) {
            let {segment: text, isWordLike} = segments[index];
            let segmentIds = model.encode(text);
            // A Unicode word boundary can split a BERT vocabulary word. Join across
            // that boundary until the original tokens can be allocated intact.
            while (!segmentIds.every((id, offset) => id === ids[first + offset]) ||
                   model.token(ids[first + segmentIds.length])?.startsWith('##')) {
                assert.ok(++index < segments.length, 'Could not align words to the original model input');
                text += segments[index].segment;
                isWordLike ||= segments[index].isWordLike;
                segmentIds = model.encode(text);
                wordBoundaryJoins++;
            }
            const scored = segmentIds.flatMap((id, offset) => model.scoreable(id) ? [first + offset] : []);
            if (isWordLike && scored.length) wordGroups.push(scored);
            if (!isWordLike) wordGroups.push(...scored.map(position => [position]));
            first += segmentIds.length;
        }
        assert.equal(first, ids.length - 1);
        const position = (text, offset) => 1 + model.encode(text.slice(0, offset)).length;
        const coreStart = position(view.text, coreRange.start);
        const coreIds = model.encode(core.text);
        assert.deepEqual(ids.slice(coreStart, coreStart + coreIds.length), coreIds);

        function renderDeletion(keys) {
            const kept = new Set(units.filter(other => !keys.includes(other.key)).map(other => other.key));
            assert.equal(kept.size + keys.length, units.length);
            const pruned = retainedView(preview, kept, budget.countTokens);
            const after = model.tokenizer.encode(pruned.text, {add_special_tokens: true});
            const shiftedStart = position(pruned.text, locateCore(pruned, core).start);
            assert.deepEqual(after.slice(shiftedStart, shiftedStart + coreIds.length), coreIds);
            return {after, coreShift: shiftedStart - coreStart};
        }
        const deletions = units.map(unit => {
            const start = position(view.text, unit.start);
            const pieces = model.encode(unit.text);
            const end = start + pieces.length;
            assert.deepEqual(ids.slice(start, end), pieces);
            const {after, coreShift} = renderDeletion([unit.key]);
            const simpleSplice = [...ids.slice(0, start), ...ids.slice(end)];
            return {key: unit.key, start, end, after, coreShift,
                spliceMatches: after.length === simpleSplice.length && after.every((v,i) => v === simpleSplice[i])};
        });
        // Previously reviewed pairs with different relationships. Check the second
        // deletion against the actual state after the first deletion.
        const pair = [
            ['Family Group Life Insurance (FSGLI) | Veterans Affairs#1_0', 13, 's17', 's22'],
            ['qmsum-test-0', 70, 's4', 's5'],
            ['qmsum-test-13', 73, 's10', 's22'],
        ].find(([source, index]) => source === example.source && index === example.coreIndex);
        const joint = pair ? {keys: pair.slice(2), ...renderDeletion(pair.slice(2))} : null;
        rows.push({source: example.source, coreIndex: example.coreIndex, inputHash: example.inputHash,
            ids, coreStart, coreEnd: coreStart + coreIds.length, wordGroups, wordBoundaryJoins, deletions, joint});
    }
    process.stdout.write(JSON.stringify(rows));
} finally {
    budget.close();
}
