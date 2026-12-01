import assert from 'node:assert/strict';
import test from 'node:test';
import {chunk,createDocumentIndex,getChunkPassage} from '../src/index.js';

const embed = async texts => texts.map(t=>[t.length,1]);

test('structural merging and splitting share the chunk budget across formats and size units',async()=>{
    const prose='Red beans simmer. They soften slowly.';
    const raw='# Care\n\n'+prose+'\n\nWash rice.\n\nCover pan.';
    const html='<section><h1>Care</h1><p>'+prose+'</p><p>Wash rice.</p><p>Cover pan.</p></section>';
    const characterDefaults=await chunk(raw);
    const tokenDefaults=await chunk(raw,{sizeUnit:'tokens',countTokens:s=>s.length});
    assert.equal(characterDefaults.maxPassageSize,2048);
    assert.equal(tokenDefaults.maxPassageSize,512);
    assert.ok(!('maxStructuralMergeSize' in characterDefaults) && !('maxStructuralMergeSize' in tokenDefaults));
    for(const strategy of ['blocks']) {
        for(const format of ['text','markdown','html']) {
            for(const sizing of [{},{sizeUnit:'tokens',countTokens:s=>s.length}]) {
                const source=format==='html'?html:raw;
                const options={...sizing,format,strategy,maxChunkSize:100,maxPassageSize:100,
                    embedBatch:async ts=>ts.map(()=>[1]),joinParagraphs:strategy==='semantic',returnEmbedding:false};
                const d=await chunk(source,options);
                assert.equal(d.chunks.filter(c=>c.layout===strategy).length,1);
                assert.ok(d.chunks.every(c=>c.citations.every(r=>source.slice(r.start,r.end)===c.text.slice(r.outputStart,r.outputEnd))));
                assert.ok(d.chunks.every((_,i)=>getChunkPassage(d,i).text.length<=100));
                const small=await chunk(source,{...options,maxChunkSize:22});
                const texts=small.chunks.filter(c=>c.layout===strategy).map(c=>c.text.trim());
                assert.ok(texts.includes('Red beans simmer.') && texts.includes('They soften slowly.'));
                assert.ok(texts.includes('Wash rice.\n\nCover pan.'));
                assert.ok(texts.every(t=>t.length<=22));
                assert.deepEqual(small.nodes,d.nodes); // Chunk formation never collapses the saved source tree.
            }
        }
    }
    const nested=await chunk('# A\n\n## B\n\n'+prose,{format:'markdown',maxChunkSize:100});
    assert.equal(nested.chunks.length,1);
    assert.deepEqual(nested.chunks[0].headingPath,['A']);
    const json=await chunk('{"a":{"x":111,"y":222},"b":333}',{format:'json',maxChunkSize:22});
    assert.deepEqual(json.chunks.map(c=>c.jsonPointer),['/a','/b']);
    const nonadditive=await chunk('Wash rice.\n\nCover pan.',{sizeUnit:'tokens',maxChunkSize:5,
        countTokens:s=>s.includes('rice.\n\nCover')?50:s.split(/\s+/u).length});
    assert.equal(nonadditive.chunks.length,2);
    for(const name of ['maxStructuralSize','maxStructuralMergeSize']) {
        await assert.rejects(chunk(raw,{[name]:18}),/Use maxChunkSize for the chunking strategy/);
    }
});

test('a fitting group and an equally sized original paragraph use the same size target',async()=>{
    const paragraphs=['First. '.repeat(29).trim(),'Second. '.repeat(25).trim()];
    for(const strategy of ['blocks']) {
        for(const sizing of [{},{sizeUnit:'tokens',countTokens:s=>s.length}]) {
            const options={...sizing,strategy,maxChunkSize:512,embedBatch:async ts=>ts.map(()=>[1]),returnEmbedding:false};
            for(const separator of [' ','\n\n']) {
                const source=paragraphs.join(separator);
                const doc=await chunk(source,options);
                assert.deepEqual(doc.chunks.filter(c=>c.layout===strategy).map(c=>c.text),[source]);
                const smaller=await chunk(source,{...options,maxChunkSize:256});
                const cores=smaller.chunks.filter(c=>c.layout===strategy);
                assert.ok(cores.length>1 && cores.every(c=>c.text.length<=256));
            }
        }
    }
});

test('large routing nodes rank passages and require an explicit full-node lookup',async()=>{
    const raw='# Guide\n\nFirst longer paragraph.\n\nSecond longer paragraph.\n\n# End\n\nTiny.\n\nFin.';
    const options={sourceId:'guide',sizeUnit:'tokens',countTokens:s=>s.length,maxChunkSize:22,maxPassageSize:45};
    const d=await chunk(raw,options);
    const saved=JSON.parse(JSON.stringify(d));
    const index=await createDocumentIndex([saved],embed,{includeSections:true,includeDocuments:true,countTokens:options.countTokens});
    assert.deepEqual((await index.searchNodes([1,0],{types:['section']})).map(h=>h.node.headingPath),[['End']]);
    assert.deepEqual(await index.searchNodes([1,0],{types:['document']}),[]);
    await assert.rejects(index.searchNodes([1,0],{includeOversized:'false'}),/includeOversized/);
    const [full]=await index.searchNodes([1,0],{types:['document'],includeOversized:true});
    assert.equal(full.node.text,raw);
    const hits=await index.search([1,0],{sectionWeight:.15,documentWeight:.10,useContainedSections:true});
    assert.ok(hits.length && hits.every(h=>h.passage.text.length<=45));
    const large=await chunk(raw,{...options,maxChunkSize:90,maxPassageSize:100});
    for (const docs of [[large,saved],[saved,large]]) {
        const shared=await createDocumentIndex(docs,embed,{includeDocuments:true,countTokens:options.countTokens});
        assert.deepEqual(await shared.searchNodes([1,0],{types:['document']}),[]);
    }
});

test('legacy snapshots retain their saved node and introduction limits',async()=>{
    const raw='# Introduction\n\nFirst.\n\nSecond.';
    const doc=await chunk(raw,{format:'markdown',maxChunkSize:8,maxPassageSize:100});
    assert.deepEqual(getChunkPassage(doc,0).introductions.map(n=>n.text),['# Introduction']);
    const current=await createDocumentIndex(doc,embed,{includeDocuments:true});
    assert.equal((await current.searchNodes([1,0],{types:['document']})).length,1);
    for(const name of ['maxStructuralSize','maxStructuralMergeSize']) {
        const saved={...JSON.parse(JSON.stringify(doc)),[name]:8};
        assert.deepEqual(getChunkPassage(saved,0).introductions,[]);
        const index=await createDocumentIndex(saved,embed,{includeDocuments:true});
        assert.deepEqual(await index.searchNodes([1,0],{types:['document']}),[]);
        assert.equal((await index.searchNodes([1,0],{types:['document'],includeOversized:true}))[0].node.text,raw);
    }
});

test('document strategies preserve legacy text and citation occurrence through normalization', async () => {
    const raw = '  Same.\r\n\r\nSame.\r\n\r\nLast   word.  ';
    for (const strategy of ['blocks','pack','semantic']) {
        const opts = {strategy,sourceId:'repeat',maxChunkSize:8,embedBatch:embed,returnEmbedding:false};
        const {chunks} = await chunk(raw,opts);
        assert.deepEqual(chunks.filter(c=>c.layout===strategy).map(c=>c.text),strategy==='semantic' ?
            ['Same.\n\nSame.\n\nLast word.'] : ['Same.','Same.','Last word.']);
        assert.deepEqual(chunks.slice(0,2).map(c=>c.citations[0].start),[2,11]);
        assert.ok(chunks.every(c=>c.sourceId==='repeat'));
        const last = chunks.at(-1);
        assert.ok(last.citations.some(r=>raw.slice(r.start,r.end)==='   ' && last.text.slice(r.outputStart,r.outputEnd)===' '));
    }
});

test('overlap, hard token splits and displayed/indexed prefixes retain their own coordinates',async()=>{
    const raw='One. One. One. One.';
    const {chunks}=await chunk(raw,{strategy:'pack',maxChunkSize:9,chunkOverlap:4,chunkPrefix:'P'});
    assert.deepEqual(chunks.map(c=>c.citations[0].start),[0,5,10]);
    for(const c of chunks) assert.equal(c.citations[0].outputStart,3);
    const small=await chunk('αβγδαβγδ',{strategy:'pack',sizeUnit:'tokens',maxChunkSize:4,countTokens:t=>t.length});
    assert.deepEqual(small.chunks.map(c=>c.citations[0].start),[0,4]);
    const {chunks:[prefixed]}=await chunk('Body.',{chunkPrefix:'Heading',excludeChunkPrefixInResults:true});
    assert.equal(prefixed.text,'Body.');
    assert.equal(prefixed.embeddingText,'Heading: Body.');
    await assert.rejects(chunk('body',{sizeUnit:'tokens'}),/countTokens/);
    await assert.rejects(chunk('body',{maxChunkTokens:5}),/sizeUnit/);
});

test('HTML citations refer to visible original text, normalized whitespace and complete entities',async()=>{
    const html='<p hidden>A &amp; B</p><p>A &amp; B</p><p>A &amp; B</p>';
    for (const strategy of ['blocks','semantic','pack']) {
        const doc=await chunk(html,{format:'html',strategy,embedBatch:embed,maxChunkSize:5,returnEmbedding:false});
        const layout=doc.chunks.filter(c=>c.layout===strategy);
        assert.deepEqual(layout.map(c=>c.text),strategy==='semantic'?['A & B\n\nA & B']:['A & B','A & B']);
        const offsets=layout.flatMap(c=>c.citations.filter(r=>html.slice(r.start,r.end)==='&amp;'));
        assert.deepEqual(offsets.map(r=>[r.start,r.end,r.outputEnd-r.outputStart]),[[28,33,1],[44,49,1]]);
    }
    const foster=await chunk('<table>First<tr><td>Cell</td></tr>Second</table>',{format:'html'});
    assert.equal(foster.nodes[0].text,'FirstSecond\n\nCell');
    assert.equal(foster.nodes[0].citations.length,3);
    const {chunks:[body]}=await chunk('<p>X\0\uFFFD</p>',{format:'html'});
    assert.equal(body.text,'X\uFFFD');
    assert.equal(body.citations.at(-1).start,5);
    const {chunks:[area]}=await chunk('<textarea>\0\uFFFD</textarea>',{format:'html'});
    assert.equal(area.text,'\uFFFD\uFFFD');
});

test('Markdown exposes nested authored sections, headings, list introductions and hidden-source gaps',async()=>{
    const raw='---\nsecret: private\n---\n\n# Topic\n\nItems:\n\n- Red\n- Blue\n\n## Nested\n\nBody.\n\n[unused]: /hidden\n';
    const d=await chunk(raw,{sourceId:'notes',format:'markdown',maxChunkSize:11});
    const [topic,nested]=d.nodes.filter(n=>n.type==='section');
    assert.equal(nested.parentId,topic.id);
    assert.deepEqual(nested.headingPath,['Topic','Nested']);
    assert.equal(d.nodes[nested.introducedBy].text,'## Nested');
    const list=d.nodes.find(n=>n.type==='list');
    assert.equal(d.nodes[list.introducedBy].text,'Items:');
    const items=d.nodes.filter(n=>n.type==='listItem');
    assert.ok(items.every(n=>n.parentId===list.id && n.introducedBy===list.introducedBy));
    assert.doesNotMatch(d.nodes[0].text,/private|hidden/);
    assert.ok(d.nodes.every(n=>n.sourceId==='notes'));
    assert.ok(d.chunks.every(c=>c.nodeIds.every(i=>d.nodes[i])));
    const index=d.chunks.findIndex(c=>c.text.includes('Red'));
    assert.ok(getChunkPassage(d,index).introductions.some(n=>n.id===list.introducedBy));
});

test('passage clips a neighbor that spans a sibling heading, and keeps whole center passages',async()=>{
    const raw='# A\n\nAlpha one.\n\nAlpha two.\n\n# B\n\nBeta one.\n\nBeta two.';
    const d=await chunk(raw,{strategy:'pack',maxChunkSize:21});
    const crossing=d.chunks.findIndex(c=>c.text.includes('Alpha two.') && c.text.includes('# B'));
    assert.ok(crossing>=0);
    const left=getChunkPassage(d,crossing-1), center=getChunkPassage(d,crossing);
    assert.match(left.text,/Alpha two\./); assert.doesNotMatch(left.text,/# B|Beta/);
    assert.match(center.text,/# B/); assert.match(center.text,/Alpha two\./);
    assert.equal(getChunkPassage(d,crossing,{neighbors:0}).text,d.chunks[crossing].text);
    for (const [format,source,opts] of [['json','[{"v":1},{"v":2}]',{}],['text','red|blue',{separator:'|'}]]) {
        const doc=await chunk(source,{format,...opts});
        assert.equal(getChunkPassage(doc,0).text,doc.chunks[0].text);
        assert.equal(getChunkPassage(doc,1).text,doc.chunks[1].text);
    }
});

test('the index deduplicates vectors, keeps citations for each source, and embeds a query once',async()=>{
    const raw='Iris grows. Roses bloom.\n\nWater the iris.';
    const a=await chunk(raw,{sourceId:'a'});
    const b=await chunk(raw,{sourceId:'b'});
    const values=new Map([[a.chunks[0].text,[0,1]],['Water the iris.',[1,0]],['which?',[1,0]]]);
    const calls=[];
    const provider=async ts=>{calls.push(...ts);return ts.map(t=>values.get(t)??[-1,0]);};
    const index=await createDocumentIndex([a,b,a],provider);
    assert.equal(index.stats.uniqueEmbeddings,3);
    const hits=await index.search('which?');
    assert.equal(calls.filter(x=>x==='which?').length,1);
    assert.deepEqual(hits.map(h=>h.sourceId),['a','b']);
    assert.equal(hits[0].score,.5);
    assert.equal(hits[0].match.text,'Water the iris.');
    assert.equal(raw.slice(hits[0].match.citations[0].start,hits[0].match.citations[0].end),'Water the iris.');
    assert.equal(hits[0].chunk.text,raw); assert.equal(hits[0].passage.text,raw);
    assert.equal((await index.search([1,0],{distinct:false})).length,3);
    assert.equal(calls.length,4);
    await assert.rejects(index.search([1,2,3]),/dimension/);
});

test('paragraph searches distinguish identical text by its nearest heading and cite the winning occurrence',async()=>{
    const body='Pay the deposit.';
    const markdown='# Guide\n\n## Opening\n\n'+body+'\n\nSend a form.\n\n## Renewals\n\n'+body+'\n\nKeep a receipt.';
    const html='<h1>Guide</h1><h2>Opening</h2><p>'+body+'</p><p>Send a form.</p><h2>Renewals</h2><p>'+body+'</p><p>Keep a receipt.</p>';
    const sources={markdown,html,text:markdown};
    const documents=[];
    for (const [format,raw] of Object.entries(sources)) {
        for (const strategy of ['blocks','semantic']) {
            documents.push(await chunk(raw,{format,sourceId:format,strategy,maxChunkSize:54,
                embedBatch:embed,returnEmbedding:false,similarityThreshold:-1}));
        }
    }
    const inputs=[];
    const query=[1,0], renewal='Renewals\n\n'+body;
    const index=await createDocumentIndex(documents,async texts=>{
        inputs.push(...texts);
        return texts.map(t=>t===renewal?query:[0,1]);
    });
    for (const key of [renewal,'Opening\n\n'+body]) assert.equal(inputs.filter(t=>t===key).length,1);
    assert.ok(!inputs.includes(body));
    const hits=await index.search(query,{neighbors:0,limit:3});
    const nodes=await index.searchNodes(query,{types:['paragraph'],limit:3});
    assert.deepEqual(new Set(hits.map(h=>h.sourceId)),new Set(Object.keys(sources)));
    const nodeBySource=new Map(nodes.map(h=>[h.sourceId,h.node]));
    for (const {sourceId,score,match,chunk,passage} of hits) {
        assert.equal(score,.5);
        assert.deepEqual(match,nodeBySource.get(sourceId));
        assert.equal(match.text,body);
        assert.deepEqual(match.headingPath,['Guide','Renewals']);
        const start=sources[sourceId].lastIndexOf(body);
        assert.deepEqual(match.citations,[{start,end:start+body.length,outputStart:0,outputEnd:body.length}]);
        assert.equal(passage.text,chunk.text);
    }
});

test('a saved paragraph without a heading uses its own text for retrieval',async()=>{
    const doc=JSON.parse(JSON.stringify(await chunk('Unheaded.\n\nMore detail.')));
    const [first,second]=doc.nodes.filter(n=>n.type==='paragraph');
    delete first.headingPath;
    second.headingPath=['  '];
    const inputs=[];
    const index=await createDocumentIndex([doc],texts=>{inputs.push(...texts);return embed(texts);});
    assert.deepEqual(new Set(inputs),new Set([doc.chunks[0].text,first.text,second.text]));
    assert.equal((await index.searchNodes([1,0],{types:['paragraph']})).length,2);
});

test('section and whole-document keys can be searched directly or used to rank cited passages',async()=>{
    const d=await chunk('# First\n\nRed.\n\nBlue.\n\n# Second\n\nWhite.\n\nBlack.',{maxChunkSize:8});
    const index=await createDocumentIndex([d],embed,{includeSections:true,includeDocuments:true});
    const sections=await index.searchNodes([1,0],{types:['section']});
    assert.equal(sections.length,2);
    assert.equal((await index.searchNodes([1,0],{types:['document']})).length,1);
    assert.equal((await index.search([1,0],{sectionWeight:.15,documentWeight:.3,useContainedSections:true})).length>0,true);
    const bare=await createDocumentIndex([d],embed);
    await assert.rejects(bare.search('q',{sectionWeight:.15}),/Enable/);
    assert.deepEqual(await bare.searchNodes('q',{types:['sentence']}),[]);
    assert.deepEqual(await bare.search('q',{limit:0}),[]);
});

test('semantic paragraph joins preserve internal cuts, section boundaries, source positions and both budget modes',async()=>{
    const input = '# A\n\nAlpha. Berry.\n\nCedar. Delta.\n\n# B\n\nElm.';
    const directions = async ts=>ts.map((_,i)=>Array.from({length:ts.length},(_,j)=>Number(i===j)));
    const opts={strategy:'semantic',embedBatch:directions,similarityThreshold:1,
        maxChunkSize:Infinity,returnEmbedding:false};
    for (const format of ['text','markdown']) {
        const base=await chunk(input,{...opts,format,joinParagraphs:false});
        assert.ok(base.chunks.filter(c=>c.layout==='semantic').every(c=>!c.text.includes('Berry.\n\nCedar.')));
        const d=await chunk(input,{...opts,format,joinParagraphs:true});
        const joined=d.chunks.filter(c=>c.layout==='semantic').find(c=>c.text.includes('Berry.\n\nCedar.'));
        assert.ok(joined); assert.doesNotMatch(joined.text,/Alpha|Delta|# B/);
        assert.equal(input.slice(joined.citations[0].start,joined.citations.at(-1).end),joined.text);
        assert.ok(d.nodes.some(n=>n.type==='paragraph' && n.text==='Alpha. Berry.'));
        for (const sizing of [{maxChunkSize:10},{sizeUnit:'tokens',countTokens:s=>s.length,maxChunkSize:10}]) {
            const limited=await chunk(input,{...opts,format,joinParagraphs:true,...sizing});
            assert.ok(limited.chunks.every(c=>!c.text.includes('Berry.\n\nCedar.')));
        }
    }
    await assert.rejects(chunk(input,{joinParagraphs:true}),/semantic/);
});

test('source-outline ranges rank original chunks independently of chunk and reading boundaries',async()=>{
    const raw='Forecast.\r\n\r\nInsurance\r\n\r\nAuto cover.\r\n\r\nLife cover.';
    const plain=await chunk(raw,{maxChunkSize:9});
    const start=raw.indexOf('Insurance');
    const range={start,end:raw.length,headingPath:['Insurance']};
    const doc=await chunk(raw,{maxChunkSize:9,sectionRanges:[range,range]});
    assert.deepEqual(doc.chunks.map(c=>c.text),plain.chunks.map(c=>c.text));
    for(const [i] of doc.chunks.entries()) assert.deepEqual(getChunkPassage(doc,i),getChunkPassage(plain,i));
    const section=doc.nodes.find(n=>n.retrievalOnly);
    assert.equal(doc.nodes.filter(n=>n.retrievalOnly).length,1);
    assert.deepEqual(section.headingPath,['Insurance']);
    assert.equal(section.citations[0].start,start);
    const provider=async ts=>ts.map(t=>t===section.text || t==='Forecast.'?[0,1]:[1,0]);
    const index=await createDocumentIndex([doc],provider,{includeSections:true});
    assert.equal((await index.searchNodes([1,0],{types:['section']}))[0].node.id,section.id);
    const baseline=await index.search([1,0],{distinct:false,neighbors:0});
    const routed=await index.search([1,0],{sectionWeight:.15,distinct:false,neighbors:0});
    assert.equal(baseline.find(h=>h.chunk.text==='Auto cover.').score,1);
    assert.equal(routed.find(h=>h.chunk.text==='Auto cover.').score,.85);
    await assert.rejects(chunk(raw,{sectionRanges:[{start:0,end:15},{start:10,end:20}]}),/disjoint or nested/);
    assert.ok((await chunk(raw,{sectionRanges:[range]})).nodes.some(n=>n.retrievalOnly));
});

test('a passage expansion target keeps the complete core and only fitting neighboring text',async()=>{
    const raw='Left far. Left near.\n\nCenter here.\n\nRight near. Right far.';
    const countTokens=s=>s.length;
    for (const strategy of ['blocks','semantic','pack']) {
        const d=await chunk(raw,{strategy,embedBatch:embed,returnEmbedding:false,
            similarityThreshold:-1,sizeUnit:'tokens',countTokens,maxChunkSize:21,maxPassageSize:37});
        const index=await createDocumentIndex([d],embed);
        const hits=await index.search('near',{limit:100,distinct:false});
        assert.equal(hits.length,d.chunks.length);
        for(const h of hits) {
            assert.ok(h.chunk.layout==='semantic' || h.chunk.text.length<=21);
            assert.ok(h.passage.text.length<=Math.max(37,h.chunk.text.length));
            assert.ok(h.passage.text.includes(h.chunk.text));
            assert.equal(getChunkPassage(d,h.chunkIndex,{neighbors:0}).text,h.chunk.text);
            for(const r of h.passage.citations) assert.equal(raw.slice(r.start,r.end),h.passage.text.slice(r.outputStart,r.outputEnd));
        }
        if(strategy==='blocks') {
            const h=hits.find(h=>h.chunk.text==='Center here.');
            assert.equal(h.passage.text,'Left near.\n\nCenter here.\n\nRight near.');
        }
        const restored=JSON.parse(JSON.stringify(d));
        await assert.rejects(createDocumentIndex([restored],embed),/countTokens/);
        const reopened=await createDocumentIndex([restored],embed,{countTokens});
        assert.deepEqual(await reopened.search('near'),await index.search('near'));
    }
});

test('the passage target never splits large cores, prefixes or an indivisible character',async()=>{
    const raw='ab'.repeat(6000);
    for(const strategy of ['blocks','semantic','pack']) {
        const d=await chunk(raw,{strategy,embedBatch:embed,returnEmbedding:false,
            maxChunkSize:Infinity,maxPassageSize:220,chunkPrefix:'Title'});
        assert.equal(d.chunks.filter(c=>c.layout===strategy).length,1);
        assert.equal(d.chunks.filter(c=>c.layout===strategy).map(c=>c.text.slice('Title: '.length)).join(''),raw);
        assert.ok(d.chunks.every((c,i)=>getChunkPassage(d,i).text===c.text));
    }
    await assert.rejects(chunk('X',{maxPassageSize:Infinity}),/maxPassageSize/);
    const tiny=await chunk('😀',{maxPassageSize:1});
    assert.equal(tiny.chunks[0].sizeLimitExceeded,undefined);
    assert.equal((await (await createDocumentIndex([tiny],embed)).search('x'))[0].passage.text,'😀');
    assert.equal(getChunkPassage(tiny,0).text,'😀');
    const countTokens=s=>s.length+(s.includes('One.\n\nTwo.')?100:0);
    const doc=await chunk('One.\n\nTwo.\n\nThree.',{sizeUnit:'tokens',countTokens,maxChunkSize:6,maxPassageSize:20});
    for(const [i] of doc.chunks.entries()) assert.ok(countTokens(getChunkPassage(doc,i).text)<=20);
    const legacy=await chunk('Old passage.');
    delete legacy.maxPassageSize;
    delete legacy.sizeUnit;
    const legacyIndex=await createDocumentIndex([legacy],embed);
    assert.equal((await legacyIndex.search('Old.'))[0].passage.text,'Old passage.');
});

test('sentence keys are optional, and grouped keys preserve paragraph, chunk and citation identity',async()=>{
    const text='Green one. Green two. Blue one. Blue two.\n\nBlue three. Blue four.';
    const docs=await Promise.all(['blocks','semantic'].map(strategy=>chunk(text,{
        sourceId:'colors',strategy,embedBatch:embed,returnEmbedding:false,similarityThreshold:-1,maxChunkSize:1000})));
    const ask=async texts=>texts.map(t=>t.startsWith('Green')?[1,0]:[0,1]);
    const defaults=await createDocumentIndex(docs,ask);
    assert.deepEqual(await defaults.searchNodes([1,0],{types:['sentence','sentenceGroup']}),[]);
    const calls=[];
    const semantic=await createDocumentIndex(docs,async ts=>{calls.push(...ts);return ask(ts);},{
        sentenceGrouping:{maxSentences:3,minSimilarity:.8}
    });
    const groups=(await semantic.searchNodes([1,0],{types:['sentenceGroup']})).map(h=>h.node);
    assert.deepEqual(groups.map(g=>g.text),['Green one. Green two.','Blue one. Blue two.','Blue three. Blue four.']);
    assert.ok(groups.every(g=>g.sourceId==='colors' && g.nodeIds.length===2 &&
        g.text===text.slice(g.citations[0].start,g.citations.at(-1).end)));
    assert.equal(calls.filter(s=>s==='Green one.').length,1);
    assert.ok(semantic.stats.uniqueEmbeddings<calls.length);
    const fixedCalls=[];
    const fixed=await createDocumentIndex(docs,async ts=>{fixedCalls.push(...ts);return ask(ts);},{sentenceGrouping:{}});
    assert.ok(!fixedCalls.includes('Green one.'));
    assert.ok((await fixed.searchNodes([1,0],{types:['sentenceGroup']})).some(h=>h.node.nodeIds.length===3));
    const individual=await createDocumentIndex(docs,ask,{detailTypes:['paragraph','sentence']});
    assert.equal((await individual.searchNodes([1,0],{types:['sentence'],limit:10})).length,6);
    const small=await chunk(text,{maxChunkSize:22});
    const short=await createDocumentIndex([small],ask,{sentenceGrouping:{maxSentences:3}});
    assert.ok((await short.searchNodes([1,0],{types:['sentenceGroup']})).every(h=>small.chunks.some(c=>c.text.includes(h.node.text))));
    await assert.rejects(createDocumentIndex(docs,ask,{sentenceGrouping:{minSimilarity:1.1}}),/minSimilarity/);
});
