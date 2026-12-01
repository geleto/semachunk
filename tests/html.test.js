import assert from 'node:assert/strict';
import test from 'node:test';
import {chunk,createDocumentIndex} from '../src/index.js';

const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const countTokens = text => words(text).length;
const topics = texts => texts.map(t => [/key|token/i.test(t) ? 1 : 0, /plant|crop/i.test(t) ? 1 : 0, .1]);
const shape = d => d.nodes.map(n => [n.type,n.parentId,n.headingPath,n.introducedBy]);

test('inline formatting is transparent to merging and splitting while citations keep their HTML occurrences',async()=>{
    const plain='<p>First &amp; second. Third. Fourth.</p>';
    const decorated='<p><span><strong>Fi</strong>rst</span> &amp; <em>second.</em>\n' +
        '<span><i>Third.</i></span> <s>Fourth.</s></p>';
    for (const strategy of ['blocks','semantic','pack']) {
        for (const sizeUnit of ['characters','tokens']) {
            for (const maxChunkSize of [20,100]) {
                const options={format:'html',strategy,sizeUnit,countTokens:s=>s.length,maxChunkSize,
                    embedBatch:async ts=>ts.map(()=>[1]),returnEmbedding:false};
                const a=await chunk(plain,options), b=await chunk(decorated,options);
                assert.deepEqual(b.chunks.map(c=>c.text),a.chunks.map(c=>c.text));
                assert.deepEqual(shape(b),shape(a));
                for (const c of b.chunks) {
                    for (const r of c.citations) {
                        const raw=decorated.slice(r.start,r.end).replaceAll('&amp;','&').replace(/\s+/gu,' ');
                        assert.equal(c.text.slice(r.outputStart,r.outputEnd),raw);
                    }
                }
            }
        }
    }
});

test('minified blocks and inline hard breaks retain structure through formatting wrappers',async()=>{
    const source='<p><strong>First.</strong><br><span>Second.</span></p><p><em>Third.</em></p>';
    const doc=await chunk(source,{format:'html',maxChunkSize:1});
    assert.deepEqual(doc.chunks.map(c=>c.text),['First.','Second.','Third.']);
    assert.deepEqual(doc.nodes.filter(n=>n.type==='paragraph').map(n=>n.text),['First. Second.','Third.']);
    for (const tag of ['a href="/guide"','code']) {
        const name=tag.split(' ')[0];
        const protectedInput=`<p>Lead. <${tag}><strong>Keys.</strong> <span>Crops.</span></${name}> Tail.</p>`;
        const protectedDoc=await chunk(protectedInput,{format:'html',maxChunkSize:1});
        assert.deepEqual(protectedDoc.chunks.map(c=>c.text),['Lead.','Keys. Crops.','Tail.']);
    }
});

test('HTML preserves semantic containers and shares the Markdown heading outline through presentational wrappers',async()=>{
    const markdown = '## Guide\n\n### Keys\n\nRotate keys.\n\n- Issue one.\n  - Store it.\n\n> Keep a copy.\n\n' +
        '| Name | Value |\n| --- | --- |\n| Type | Token |\n\n```\nkey = 1\n```\n\n### Crops\n\nPlant barley.';
    const html = '<article><header><h2>Guide</h2></header><section><div><h3>Keys</h3><p>Rotate <em>keys</em>.</p></div>' +
        '<ul><li>Issue one.<ul><li>Store it.</li></ul></li></ul><blockquote><p>Keep a copy.</p></blockquote>' +
        '<table><tr><th>Name</th><th>Value</th></tr><tr><td>Type</td><td>Token</td></tr></table>' +
        '<pre><code>key = 1</code></pre></section><section><h3>Crops</h3><p>Plant barley.</p></section></article>';
    const opts = {sizeUnit:'tokens',countTokens,maxChunkSize:100};
    const a = await chunk(html,{...opts,format:'html'}), b = await chunk(markdown,{...opts,format:'markdown'});
    const contentShape = d => d.nodes.filter(n=>n.type!=='article' && !(n.type==='section' && n.introducedBy===undefined))
        .map(n=>[n.type,n.headingPath]);
    assert.deepEqual(contentShape(a),contentShape(b));
    assert.deepEqual(words(a.chunks[0].text),words(b.chunks[0].text));
    assert.deepEqual(a.nodes.filter(n=>n.type==='section' && n.introducedBy!==undefined).map(n=>n.headingPath),
        [['Guide'],['Guide','Keys'],['Guide','Crops']]);
    assert.equal(a.nodes.filter(n=>n.type==='article').length,1);
});

test('HTML headings stay inside semantic containers and single-child articles retain their ownership',async()=>{
    const source='<h1>Guide</h1><section><h2>Empty</h2></section><p>Outside.</p>' +
        '<article><p>First record.</p></article><article><p>Second record.</p></article>';
    const doc=await chunk(source,{format:'html'});
    assert.deepEqual(doc.nodes.find(n=>n.type==='paragraph' && n.text==='Outside.').headingPath,['Guide']);
    const articles=doc.nodes.filter(n=>n.type==='article');
    assert.deepEqual(articles.map(n=>n.text),['First record.','Second record.']);
    assert.ok(articles.every(n=>doc.nodes.some(c=>c.parentId===n.id && c.type==='paragraph')));
    const nested=await chunk('<section><h2>Outer</h2><p>Intro.</p><section><h2>Inner</h2><p>Inside.</p></section>' +
        '<p>Back.</p></section><p>After.</p>',{format:'html'});
    assert.deepEqual(nested.nodes.filter(n=>n.type==='paragraph').map(n=>[n.text,n.headingPath]),
        [['Intro.',['Outer']],['Inside.',['Outer','Inner']],['Back.',['Outer']],['After.',[]]]);
    const title=await chunk('<section><h2>Only</h2></section>',{format:'html'});
    assert.deepEqual(title.chunks.map(c=>c.text),['Only']);
});

test('packing still honors headings inside preserved HTML containers and restores the outside outline',async()=>{
    const source='<h1>Guide</h1><p>Intro.</p><article><h2>One</h2><p>Alpha.</p>' +
        '<section><h2>Two</h2><p>Beta.</p></section></article><p>Outside.</p>';
    const doc=await chunk(source,{format:'html',strategy:'pack',maxChunkSize:1000});
    assert.deepEqual(doc.chunks.map(c=>c.text),['Guide\n\nIntro.','One\n\nAlpha.','Two\n\nBeta.','Outside.']);
    assert.deepEqual(doc.nodes.filter(n=>n.type==='paragraph').map(n=>n.headingPath),
        [['Guide'],['Guide','One'],['Guide','One','Two'],['Guide']]);
    for (const chunk of doc.chunks) for (const span of chunk.citations) {
        assert.equal(chunk.text.slice(span.outputStart,span.outputEnd),source.slice(span.start,span.end));
    }
});

test('a nested equal-rank heading keeps its enclosing title when a large section is split',async()=>{
    const source='<h2>Outer</h2><section><h2>Inner</h2><p>First.</p><p>'+'Long body. '.repeat(10)+'</p></section>';
    for (const strategy of ['blocks','semantic']) {
        const doc=await chunk(source,{format:'html',strategy,maxChunkSize:25,
            embedBatch:async ts=>ts.map(()=>[1]),returnEmbedding:false});
        assert.equal(doc.chunks[0].text,'Outer\n\nInner\n\nFirst.');
        assert.deepEqual(doc.nodes.find(n=>n.type==='paragraph' && n.text==='First.').headingPath,['Outer','Inner']);
    }
});

test('equivalent headed prose uses the same three strategies, budgets and retrieval',async()=>{
    const markdown = '# Guide\n\n## Keys\n\nRotate keys.\n\nIssue tokens.\n\n## Crops\n\nPlant barley.\n\nPlant corn.';
    const html = '<div><h1>Guide</h1><section><h2>Keys</h2><p>Rotate keys.</p><p>Issue tokens.</p></section>' +
        '<section><h2>Crops</h2><p>Plant barley.</p><p>Plant corn.</p></section></div>';
    for (const strategy of ['blocks','semantic','pack']) {
        const results=[];
        for (const [format,text] of [['html',html],['markdown',markdown]]) {
            const opts={format,strategy,sizeUnit:'tokens',countTokens,maxChunkSize:6,
                maxPassageSize:8,embedBatch:topics,returnEmbedding:false};
            const doc=await chunk(text,opts);
            assert.ok(doc.chunks.every(c=>countTokens(c.text)<=8 && c.citations.length));
            const index=await createDocumentIndex([doc],topics,{includeSections:true});
            const hits=await index.search('Which keys?',{sectionWeight:.15});
            results.push([doc.chunks.map(c=>words(c.text)),hits.map(h=>words(h.passage.text))]);
        }
        assert.deepEqual(results[0],results[1],strategy);
    }
});

test('page headings have a bounded scope, thematic breaks separate runs and entities cite the visible occurrence',async()=>{
    const html='<h1>Guide</h1><section><h2>A &amp; B</h2><p hidden>same</p><p>same</p></section>' +
        '<p>Outside.</p><hr><p>After the rule.</p>';
    for (const strategy of ['blocks','semantic','pack']) {
        const d=await chunk(html,{format:'html',strategy,embedBatch:topics,returnEmbedding:false});
        const heading=d.nodes.find(n=>n.type==='heading' && n.text.includes('&'));
        assert.deepEqual(heading.headingPath,['Guide','A & B']);
        const amp=heading.citations.find(r=>html.slice(r.start,r.end)==='&amp;');
        assert.equal(heading.text.slice(amp.outputStart,amp.outputEnd),'&');
        const same=d.nodes.find(n=>n.type==='paragraph' && n.text==='same');
        assert.equal(same.citations[0].start,html.lastIndexOf('same'));
        assert.deepEqual(d.nodes.find(n=>n.type==='paragraph' && n.text==='Outside.').headingPath,['Guide']);
        assert.ok(d.chunks.every(c=>!(c.text.includes('Outside.') && c.text.includes('After the rule.'))));
    }
});

test('HTML tables keep row boundaries, repeat true column headers and cite the original header each time',async()=>{
    const html='<table><caption>Measurements</caption><tr><td></td><th scope="col">Mass &amp; unit</th></tr>' +
        '<tbody><tr><th scope="row">Lime</th><td>130 grams</td></tr><tr><th scope="row">Pear</th><td>200 grams</td></tr></tbody></table>';
    const opts={format:'html',sizeUnit:'tokens',countTokens,maxChunkSize:5,maxPassageSize:5};
    const {chunks:rows}=await chunk(html,opts);
    assert.ok(rows.some(c=>c.text.includes('Measurements')));
    for (const fruit of ['Lime','Pear']) {
        const c=rows.find(c=>c.text.includes(fruit));
        assert.ok(c.text.includes('Mass & unit') && countTokens(c.text)<=5);
        assert.ok(c.citations.some(r=>html.slice(r.start,r.end)==='&amp;'));
    }
    const plain='<table><tr><td>one alpha</td></tr><tr><td>two beta</td></tr><tr><td>three gamma</td></tr></table>';
    assert.deepEqual((await chunk(plain,{...opts,maxChunkSize:2,maxPassageSize:2})).chunks.map(c=>c.text.trim()),['one alpha','two beta','three gamma']);
});

test('links and inline code protect sentence punctuation inside their labels',async()=>{
    for (const span of ['<a href="/guide">Keys. Crops.</a>','<code>Keys. Crops.</code>']) {
        const raw='<p>Lead. '+span+' Tail.</p>';
        const {chunks:rows}=await chunk(raw,{format:'html',maxChunkSize:1,maxPassageSize:64});
        assert.deepEqual(rows.map(c=>c.text),['Lead.','Keys. Crops.','Tail.']);
        assert.ok(rows[1].citations.every(r=>raw.slice(r.start,r.end)===rows[1].text.slice(r.outputStart,r.outputEnd)));
    }
});

test('code retains significant whitespace and document titles survive tight budgets in both formats',async()=>{
    const raw='<pre><code>  a &lt; b\n\n    return a</code></pre>';
    const {chunks:[code]}=await chunk(raw,{format:'html'});
    assert.equal(code.text,'  a < b\n\n    return a');
    assert.ok(code.citations.some(r=>raw.slice(r.start,r.end)==='&lt;'));
    for (const strategy of ['blocks','semantic','pack']) {
        for (const [format,input] of [['html','<h1>Only title</h1>'],['markdown','# Only title']]) {
            const doc=await chunk(input,{format,strategy,maxChunkSize:3,maxPassageSize:6,embedBatch:topics,returnEmbedding:false});
            assert.deepEqual(words(doc.chunks.filter(c=>c.layout===strategy).map(c=>c.text).join(' ')),['only','title']);
            assert.ok(doc.chunks.every(c=>c.citations.length));
            assert.ok(doc.chunks.some(c=>c.text.length>6));
        }
    }
    assert.deepEqual((await chunk('<script>noise</script>',{format:'html'})).chunks,[]);
});
