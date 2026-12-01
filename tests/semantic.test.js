import assert from 'node:assert/strict';
import test from 'node:test';
import {splitPassages} from '../src/passages.js';

const settings = { chunkingStrategy: 'semantic', combineChunksSimilarityThreshold: 0.5, returnEmbedding: false };
const parallel = texts => texts.map(() => [1]);
const topics = texts => texts.map(s => [/keys|tokens/i.test(s) ? 1 : 0, /crops|barley/i.test(s) ? 1 : 0]);
const bodies = rows => rows.map(row => row.text);

test('semantic similarity cannot join different headed scopes, including related subsections', async () => {
    const related = '# Guide\n\n## Keys\n\nMint keys. Rotate keys.\n\n## Tokens\n\nIssue tokens.';
    const other = '## Crops\n\nPlant barley.', source = related + '\n\n' + other;
    const options = { ...settings, inputFormat: 'markdown' };
    const rows = await splitPassages(source, topics, options);
    assert.deepEqual(bodies(rows), ['# Guide\n\n## Keys\n\nMint keys. Rotate keys.', '## Tokens\n\nIssue tokens.', other]);
    assert.deepEqual(rows.map(c => c.headingPath), [['Guide', 'Keys'], ['Guide', 'Tokens'], ['Guide', 'Crops']]);
    assert.deepEqual(rows.map(c => c.sectionId), [source.indexOf('## Keys'), source.indexOf('## Tokens'), source.indexOf(other)]);
    for (const c of rows) {
        const [{ start, end, outputStart }] = c.sourceRanges;
        assert.equal(outputStart, 0);
        assert.equal(source.slice(start, end), c.text);
    }
    assert.equal((await splitPassages(source, undefined, { inputFormat: 'markdown' })).length, 3);
});

test('semantic scoring and paragraph seam joins stay inside nested scopes in every prose format', async () => {
    for (const [inputFormat, source] of [
        ['text','# Guide\n\n## One\n\nAlpha.\n\nAgain.\n\n## Two\n\nBeta.'],
        ['markdown','# Guide\n\n## One\n\nAlpha.\n\nAgain.\n\n## Two\n\nBeta.'],
        ['html','<article><h1>Guide</h1><section><h2>One</h2><p>Alpha.</p><p>Again.</p></section>' +
            '<section><h2>Two</h2><p>Beta.</p></section></article>']
    ]) {
        const calls = [];
        const rows = await splitPassages(source,texts=>{calls.push(...texts);return parallel(texts);},
            {...settings,inputFormat,maxChunkSize:1000,joinParagraphs:true});
        assert.equal(rows.length,2);
        assert.ok(rows[0].text.includes('Alpha.') && rows[0].text.includes('Again.'));
        assert.ok(rows[1].text.includes('Beta.'));
        assert.ok(!rows[0].text.includes('Beta.') && !rows[1].text.includes('Alpha.'));
        assert.ok(calls.length);
        assert.ok(calls.every(s=>!(s.includes('Alpha.') && s.includes('Beta.'))));
    }
});

test('a weak sentence boundary splits even a fitting paragraph and its ancestors in all prose formats', async () => {
    for (const [inputFormat, source] of [['text', 'Rotate keys. Plant barley.'], ['markdown', '# Guide\n\nRotate keys. Plant barley.'],
        ['html', '<article><p>Rotate keys. Plant barley.</p></article>']]) {
        const rows = await splitPassages(source, topics, { ...settings, inputFormat });
        assert.deepEqual(bodies(rows).map(s => s.trim()), [inputFormat === 'markdown' ? '# Guide\n\nRotate keys.' : 'Rotate keys.', 'Plant barley.']);
    }
});

test('ordinary siblings, code and tables can join inside a scope while explicit sections stay separate', async () => {
    const first = '# One\n\nKeys.', second = '# Two\n\nMore keys.';
    const rows = await splitPassages(first + '\n\n' + second, parallel, { ...settings, inputFormat: 'markdown' });
    assert.deepEqual(bodies(rows), [first,second]);
    assert.deepEqual(rows.map(c=>c.headingPath), [['One'],['Two']]);
    const source = '# Report\n\nCrop totals.\n\n| Crop | Count |\n|---|---|\n| Barley | 5 |\n\n~~~text\nBarley: 5\n~~~';
    assert.deepEqual(bodies(await splitPassages(source, parallel, { ...settings, inputFormat: 'markdown' })), [source]);
    for (const [inputFormat, text] of [['text', 'Keys.\n\nMore keys.'], ['html', '<div><p>Keys.</p></div><div><p>More keys.</p></div>']]) {
        assert.deepEqual(bodies(await splitPassages(text, parallel, { ...settings, inputFormat })), ['Keys.\n\nMore keys.']);
    }
    assert.deepEqual(bodies(await splitPassages('<section>Keys.</section><section>More keys.</section>', parallel,
        {...settings,inputFormat:'html'})), ['Keys.','More keys.']);
});

test('semantic inputs and cores may exceed the merge target while omitted content stays absent', async () => {
    const calls = [];
    const embed = texts => { calls.push(...texts); return parallel(texts); };
    const text = '# First\n\nKeys.\n\n<!-- Hidden -->\n\n## Next\n\nMore keys.\n\n🌍';
    const countTokens = s => s.includes('🌍') ? 99 : s.length;
    const rows = await splitPassages(text, embed, { ...settings, inputFormat: 'markdown', maxChunkSize: 30,
        maxChunkTokens: 21, countTokens, chunkPrefix: 'P', excludeChunkPrefixInResults: true, returnEmbedding: true });
    assert.ok(calls.length);
    assert.ok(calls.every(s => !s.includes('Hidden')));
    assert.ok(calls.some(s => countTokens(s)>21));
    assert.ok(rows.every(c => !c.text.includes('Hidden')));
    assert.ok(rows.some(c=>c.text.includes('🌍')));
    for (const c of rows) {
        assert.equal(c.tokenLimitExceeded,undefined);
        assert.deepEqual(c.embedding, [1]);
    }
});

test('semantic splitting uses the same fixed default in text, Markdown and HTML', async () => {
    for (const inputFormat of ['text', 'markdown', 'html']) {
        const source = inputFormat === 'html' ? '<p>First. Second.</p>' : 'First. Second.';
        const options = { inputFormat, chunkingStrategy: 'semantic', returnEmbedding: false };
        for (const [cosine, expected] of [[0.14, ['First.', 'Second.']], [0.16, ['First. Second.']]]) {
            const embed = texts => texts.map(text => text.trim() === 'First.' ? [1, 0] : [cosine, Math.sqrt(1 - cosine ** 2)]);
            assert.deepEqual(bodies(await splitPassages(source, embed, options)).map(text => text.trim()), expected);
        }
    }
});

test('document calibration and an explicit fixed cutoff apply to tree edges', async () => {
    const source = 'A\n\nB\n\nC', embed = texts => texts.map(t => t === 'A' ? [0, 1] : [1, 0]);
    const options = { inputFormat: 'markdown', chunkingStrategy: 'semantic', mergeThresholdMode: 'document', returnEmbedding: false };
    assert.deepEqual(bodies(await splitPassages(source, embed, options)), ['A', 'B\n\nC']);
    assert.deepEqual(bodies(await splitPassages(source, embed, { ...options, combineChunksSimilarityThreshold: 0 })), [source]);
    assert.deepEqual(bodies(await splitPassages('Only.', assert.fail, options)), ['Only.']);
    await assert.rejects(splitPassages(source, undefined, options), /embedding callback/i);
    for (const extra of [{ inputFormat: 'json' }, { inputFormat: 'text', separator: '\n' }, { chunkOverlap: 1 }]) {
        await assert.rejects(splitPassages('', assert.fail, { ...options, ...extra }), /JSON|separator|chunkOverlap/);
    }
});
