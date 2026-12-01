import assert from 'node:assert/strict';
import test from 'node:test';
import {splitPassages} from '../src/passages.js';
import { loadMarkdownParser } from '../src/markdown-units.js';

const blocks = (source, inputFormat, options) => splitPassages(source, undefined, { inputFormat, chunkingStrategy: 'blocks', ...options });
const bodies = chunks => chunks.map(chunk => chunk.text);

test('the parser supplies nested spans before the traversal measures any token candidate', async () => {
    const source = '# Manual\n\nIntroduction.\n\n## Keys\n\nIssue. Revoke.\n\n# Next\n\nDone.';
    const { parseMarkdownTree } = await loadMarkdownParser();
    const { roots, children } = parseMarkdownTree(source, { maxChunkSize: 1, fits: assert.fail });
    assert.equal(roots.length, 2);
    const [manual] = roots;
    assert.equal(manual.end - manual.start, source.indexOf('\n\n# Next'));
    const [intro, keys] = children(manual);
    assert.equal(source.slice(intro.start, intro.end), 'Introduction.');
    assert.equal(source.slice(keys.start, keys.end), '## Keys\n\nIssue. Revoke.');
    assert.deepEqual(children(children(keys)[0]).map(n => source.slice(n.start, n.end)), ['Issue. ', 'Revoke.']);
});

test('Markdown selects the largest fitting section and checks each size limit on the rendered passage', async () => {
    const keys = '## Keys\r\n\r\nMint.\r\n\r\nDrop.';
    const source = '\uFEFF# Manual\r\n\r\n' + keys + '\r\n\r\n## More\r\n\r\n' + 'word '.repeat(20) + 'end.';
    const maxChunkSize = keys.length;
    const [whole] = await blocks(source, 'markdown', { maxChunkSize });
    assert.equal(whole.text, keys);
    assert.deepEqual(whole.headingPath, ['Manual', 'Keys']);
    assert.equal(whole.sectionId, source.indexOf('## Keys'));
    assert.deepEqual(whole.sourceRanges, [{ start: whole.sectionId, end: whole.sectionId + keys.length, outputStart: 0 }]);

    const countTokens = text => text.startsWith('P: ') && text.includes('Mint.') && text.includes('Drop.') ? 9 : 1;
    for (const options of [
        { maxChunkSize: 5, maxChunkTokens: 20, countTokens },
        { maxChunkSize, maxChunkTokens: 4, countTokens, chunkPrefix: 'P', excludeChunkPrefixInResults: true }
    ]) {
        const rows = await blocks(source, 'markdown', options);
        assert.ok(rows[0].text.includes('Mint.') && !rows[0].text.includes('Drop.'));
        assert.ok(rows[1].text.includes('Drop.'));
        assert.deepEqual(rows.slice(0, 2).map(c => c.headingPath.at(-1)), ['Keys', 'Keys']);
        for (const row of rows) assert.ok(countTokens(row.embeddingText ?? row.text) <= options.maxChunkTokens);
    }
});

test('the recursive merge joins fitting siblings under their common parent and respects omissions', async () => {
    const siblings = 'A.\n\nB.';
    const source = '# Parent\n\n' + siblings + '\n\n' + 'C'.repeat(40);
    const [joined, last] = await blocks(source, 'markdown', { maxChunkSize: siblings.length });
    assert.equal(joined.text, siblings);
    assert.deepEqual(joined.headingPath, ['Parent']);
    assert.equal(joined.sectionId, 0);
    assert.deepEqual(last.headingPath, ['Parent']);

    const filtered = '# P\n\nA.\n\n<!-- hide -->\n\nB.\n\n## Q\n\nKeep. 123. Again.\n\n## Empty';
    const rows = await blocks(filtered, 'markdown', { excludeNonLetterSentences: true });
    assert.deepEqual(bodies(rows), ['# P\n\nA.', 'B.', '## Q\n\nKeep. ', 'Again.']);
    for (const row of rows) {
        const [{ start, end }] = row.sourceRanges;
        assert.equal(filtered.slice(start, end), row.text);
    }
});

test('blank lines, wrapped prose and sentence-aligned lines have distinct roles in text and Markdown', async () => {
    const source = 'A small\nwrapped phrase. Go.\nStop. Now.\n\nOther.';
    for (const inputFormat of ['text', 'markdown']) {
        const rows = await blocks(source, inputFormat, { maxChunkSize: 29 });
        assert.deepEqual(bodies(rows).map(s => s.trim().replace(/\s+/gu, ' ')),
            ['A small wrapped phrase. Go.', 'Stop. Now.', 'Other.']);
    }
    assert.deepEqual(bodies(await blocks('Ask Dr.\nSmith tomorrow.\n\nNext.', 'text')), ['Ask Dr. Smith tomorrow.\n\nNext.']);
    assert.deepEqual(bodies(await blocks('first row  \nsecond row', 'markdown', { maxChunkSize: 12 })), ['first row  \n', 'second row']);
});

test('splitting oversized paragraphs keeps fragments from different parents separate', async () => {
    const source = 'Alpha one. A.\n\nB. Omega two.';
    for (const inputFormat of ['text','markdown']) {
        for (const sizing of [{maxChunkSize:12},{maxChunkTokens:12,countTokens:s=>s.length}]) {
            const chunks = await blocks(source,inputFormat,sizing);
            assert.deepEqual(bodies(chunks).map(s=>s.trim()),['Alpha one.','A.','B.','Omega two.']);
        }
    }
});

test('plain headings and HTML scopes supply hierarchy without promoting ordinary paragraphs', async () => {
    const section = '# Procedure\n\n## Add\n\nMint.\n\n## Remove\n\nDrop.';
    assert.deepEqual(bodies(await blocks(section + '\n\n# Other\n\nAfter.', 'text')),
        ['# Procedure\n\n## Add\n\nMint.', '## Remove\n\nDrop.', '# Other\n\nAfter.']);
    const html = '<article><h1>Keys</h1><section><h2>A &amp; B</h2><p>Issue.</p></section>' +
        '<section><h2>Remove</h2><p hidden>Secret.</p><p>Revoke.</p></section></article><p>After.</p>';
    assert.deepEqual(bodies(await blocks(html, 'html')), ['Keys\n\nA & B\n\nIssue.', 'Remove\n\nRevoke.', 'After.']);
    const small = bodies(await blocks(html, 'html', { maxChunkSize: 20 }));
    assert.deepEqual(small, ['Keys\n\nA & B\n\nIssue.', 'Remove\n\nRevoke.', 'After.']);
    assert.deepEqual(bodies(await blocks('<ul><li>One</li><li>Two</li></ul><p>After.</p>', 'html')), ['One\n\nTwo\n\nAfter.']);
});

test('headed siblings retain separate scopes, citations and omission barriers even when the document fits', async () => {
    const source = '# A\n\nOne.\n\n# B\n\nTwo.\n\n# C\n\nThree.';
    const pair = source.slice(0, source.indexOf('\n\n# C'));
    for (const options of [{ maxChunkSize: pair.length }, { maxChunkTokens: source.length, countTokens: s => s.length }]) {
        const rows = await blocks(source, 'markdown', options), [first, , last] = rows;
        assert.deepEqual(bodies(rows), ['# A\n\nOne.', '# B\n\nTwo.', '# C\n\nThree.']);
        assert.equal(first.sectionId, 0);
        assert.deepEqual(first.headingPath, ['A']);
        for (const row of rows) {
            const [{start,end,outputStart}] = row.sourceRanges;
            assert.equal(outputStart, 0);
            assert.equal(source.slice(start,end), row.text);
        }
        assert.deepEqual(last.headingPath, ['C']);
    }
    assert.deepEqual(bodies(await blocks('One.\n\n<!-- hidden -->\n\nTwo.', 'markdown')), ['One.', 'Two.']);
    assert.deepEqual(bodies(await blocks('One.\n\n123.\n\nTwo.', 'text', {excludeNonLetterSentences:true})), ['One.','Two.']);
});

test('nested scopes keep an introduction together and separate it from subsections inside a fitting ancestor', async () => {
    const inputs = [
        ['markdown', '# Guide\n\nIntro one.\n\nIntro two.\n\nSetup\n-----\n\nA.\n\n### Detail\n\nB.\n\n## Finish\n\nC.',
            ['# Guide\n\nIntro one.\n\nIntro two.', 'Setup\n-----\n\nA.', '### Detail\n\nB.', '## Finish\n\nC.']],
        ['html', '<article><h1>Guide</h1><p>Intro one.</p><p>Intro two.</p><div><h2>Setup</h2><p>A.</p>' +
            '<h3>Detail</h3><p>B.</p></div><h2>Finish</h2><p>C.</p></article>',
            ['Guide\n\nIntro one.\n\nIntro two.', 'Setup\n\nA.', 'Detail\n\nB.', 'Finish\n\nC.']]
    ];
    for (const [inputFormat, source, expected] of inputs) {
        for (const options of [{maxChunkSize:1000}, {maxChunkTokens:1000,countTokens:s=>s.length}]) {
            assert.deepEqual(bodies(await blocks(source,inputFormat,options)), expected);
        }
    }
});

test('HTML articles and sections own unheaded content but ordinary containers allow sibling merging', async () => {
    const html = '<p>Before.</p><article><p>One.</p><p>Two.</p></article><article><p>Three.</p></article>' +
        '<section><p>Four.</p></section><div><p>After one.</p></div><div><p>After two.</p></div>';
    assert.deepEqual(bodies(await blocks(html,'html',{maxChunkSize:1000})),
        ['Before.','One.\n\nTwo.','Three.','Four.','After one.\n\nAfter two.']);
    const nested = '<h2>Outer</h2><p>Intro.</p><section><h2>Inner</h2><p>Inside.</p></section><p>Back.</p>';
    assert.deepEqual(bodies(await blocks(nested,'html',{maxChunkSize:1000})),
        ['Outer\n\nIntro.','Inner\n\nInside.','Back.']);
    assert.deepEqual(bodies(await blocks('<section><h2>Empty</h2></section><p>Outside.</p>','html')),
        ['Empty','Outside.']);
});

test('Markdown headings inside a quotation cannot claim the following outside paragraph', async () => {
    const source = '# Guide\n\nIntro.\n\n> ## One\n> Alpha.\n>\n> ## Two\n> Beta.\n\nAfter.';
    const rows = await blocks(source,'markdown',{maxChunkSize:1000});
    assert.deepEqual(bodies(rows),['# Guide\n\nIntro.','> ## One\n> Alpha.','> ## Two\n> Beta.','After.']);
    assert.deepEqual(rows.map(c=>c.headingPath),[['Guide'],['Guide','One'],['Guide','Two'],['Guide']]);
    for (const row of rows) for (const {start,end,outputStart} of row.sourceRanges) {
        assert.equal(row.text.slice(outputStart,outputStart+end-start),source.slice(start,end));
    }
});
