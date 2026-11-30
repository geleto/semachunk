import assert from 'node:assert/strict';
import test from 'node:test';
import {chunk, createDocumentIndex, getChunkPassage, search} from '../src/index.js';

function vectorFor(text) {
    return Float32Array.of(1 + (text.match(/pump/gi)?.length ?? 0) * 4,
        1 + (text.match(/rose/gi)?.length ?? 0) * 4, text.length / 100);
}

test('structural reading windows extend within a section or record and preserve the immediate citations',async()=>{
    const countTokens=text=>text.length;
    const raw='# North\n\nA.\n\nB.\n\nC.\n\nD.\n\n# South\n\nX.';
    const more='Extra. A longer sentence here. Left.\n\nCore.\n\nRed. Blue. Green.\n\nAfter.';
    for (const sizing of [{sizeUnit:'characters'},{sizeUnit:'tokens',countTokens}]) {
        const doc=await chunk(raw,{...sizing,format:'markdown',maxChunkSize:3,maxPassageSize:64});
        const view=getChunkPassage(doc,0);
        assert.equal(view.text,'A.\n\nB.\n\nC.\n\nD.');
        for (const c of view.citations) assert.equal(raw.slice(c.start,c.end),view.text.slice(c.outputStart,c.outputEnd));
        assert.equal(getChunkPassage(doc,0,{neighbors:0}).text,'A.');
        assert.equal(getChunkPassage(doc,doc.chunks.length-1).text,'X.');

        // Splitting the oversized left paragraph leaves "Core." separate.
        // Extending farther left would displace the nearby sentence "Green.".
        const guarded=await chunk(more,{...sizing,maxChunkSize:20,maxPassageSize:32,
            index:true,embedBatch:async ts=>ts.map(t=>t==='Core.'?[1,0]:[0,1])});
        const saved=JSON.parse(JSON.stringify(guarded));
        const [hit]=await search(saved,[1,0],{limit:1,countTokens});
        assert.equal(hit.chunk.text,'Core.');
        assert.equal(hit.passage.text,'Left.\n\nCore.\n\nRed. Blue. Green.');
        assert.deepEqual(hit.passage,getChunkPassage(guarded,hit.chunkIndex));
        assert.ok(hit.passage.citations.some(c=>c.start<=more.indexOf('Green.') && c.end>=more.indexOf('Green.')+6));
    }
    const records='[{"a":"One","b":"Two","c":"Three","d":"Same"},{"d":"Same"}]';
    const json=await chunk(records,{format:'json',maxChunkSize:0,maxPassageSize:100});
    const first=getChunkPassage(json,0), last=getChunkPassage(json,json.chunks.length-1);
    assert.equal(first.text,'"a":"One"\n\n"b":"Two"\n\n"c":"Three"\n\n"d":"Same"');
    assert.equal(last.text,'"d":"Same"');
    assert.equal(first.citations.at(-1).start,records.indexOf('"d"'));
    assert.equal(last.citations[0].start,records.lastIndexOf('"d"'));
});

test('prepared documents can be appended and reordered with one query embedding for the entire collection',async()=>{
    const calls = [];
    const embedBatch = async texts=>{calls.push(...texts); return texts.map(vectorFor);};
    const options = {index:true,embedBatch,maxCachedEmbeddings:0};
    const garden = await chunk('Water the rose.\n\nPrune the rose.',{...options,sourceId:'garden'});
    assert.ok(garden.chunks[0].embedding instanceof Float32Array);
    assert.deepEqual(new Set(calls),new Set(garden.index.embeddings.map(([input])=>input)));
    assert.equal(calls.length,garden.index.embeddings.length);
    assert.ok(garden.index.embeddings.every(([,vector])=>Array.isArray(vector)));
    const restored = JSON.parse(JSON.stringify(garden));
    assert.deepEqual(restored.chunks[0].embedding,Array.from(garden.chunks[0].embedding));
    const docs = [garden];
    const question = 'Start the pump?';
    const query = vectorFor(question);
    calls.length = 0;
    assert.deepEqual(await search(garden,query),await search(docs,query));
    assert.equal((await search(restored,query))[0].score,(await search(garden,query))[0].score);
    assert.deepEqual(calls,[]);
    const manual = await chunk('Start the pump.\n\nStop the pump.',{...options,sourceId:'manual',returnEmbedding:false});
    assert.ok(manual.chunks.every(c=>c.embedding===undefined));
    assert.ok(calls.every(text=>!text.includes('rose')));
    docs.push(manual);
    calls.length = 0;
    const hits = await search(docs,question);
    assert.deepEqual(calls,[question]);
    assert.deepEqual(hits.map(h=>[h.sourceId,h.documentIndex]),[['manual',1],['garden',0]]);
    assert.ok(hits.every(h=>h.chunk===docs[h.documentIndex].chunks[h.chunkIndex]));
    docs.reverse();
    const [best] = await search(docs,query,{queryText:question,limit:1});
    assert.equal(best.sourceId,'manual');
    assert.equal(best.documentIndex,0);
    assert.equal(best.score,hits[0].score);
    assert.deepEqual(calls,[question]);
});

test('saved semantic documents reproduce custom-index scores and citations for both layouts and reading windows',async()=>{
    const raw = '# Repair\n\nReset the fuse.\n\nStart the pump.\n\n# Garden\n\nWater the rose.\n\nPrune the rose.';
    const countTokens = s=>s.length;
    const embedBatch = async texts=>texts.map(vectorFor);
    const options = {format:'markdown',strategy:'semantic',sourceId:'guide',sizeUnit:'tokens',countTokens,
        maxChunkSize:38,maxPassageSize:60,embedBatch,returnEmbedding:false};
    const plain = await chunk(raw,options);
    const reference = await createDocumentIndex(plain,embedBatch);
    const doc = JSON.parse(JSON.stringify(await chunk(raw,{...options,index:true})));
    assert.ok(doc.index.embeddings.some(([text])=>text==='Garden\n\nWater the rose.'));
    assert.ok(doc.index.embeddings.some(([text])=>text.includes('Water the rose.') && text.includes('Prune the rose.')));
    await assert.rejects(search(doc,[1,2,3]),/countTokens/);
    const query = vectorFor('pump');
    for (const neighbors of [0,1]) {
        for (const distinct of [true,false]) {
            const selection = {limit:20,neighbors,distinct};
            const expected = await reference.search(query,selection);
            const hits = await search(doc,query,{countTokens,...selection});
            assert.deepEqual(hits,expected);
            if (!distinct) assert.deepEqual(new Set(hits.map(h=>h.chunk.layout)),new Set(['blocks','semantic']));
        }
    }
    const reopened = await createDocumentIndex(doc,undefined,{countTokens});
    assert.deepEqual(await reopened.search(query),await reference.search(query));
    await assert.rejects(search(doc,'pump',{countTokens}),/text query/);
    const calls = [];
    const ask = async ts=>{calls.push(...ts); return ts.map(vectorFor);};
    assert.deepEqual(await search(doc,'pump',{embedBatch:ask,countTokens}),await reference.search(query,{queryText:'pump'}));
    assert.deepEqual(calls,['pump']);
});

test('global overlap suppression respects source identity and can fill the limit after duplicate hits',async()=>{
    const settings = {index:true,embedBatch:async texts=>texts.map(()=>[1]),maxChunkSize:0,strategy:'pack'};
    const named = await chunk('A. B. C.',{...settings,sourceId:'record'});
    const copy = JSON.parse(JSON.stringify(named));
    const other = await chunk('A. B. C.',settings);
    const docs = [named,copy,other];
    const reference = await createDocumentIndex(docs);
    for (const limit of [1,4,9]) {
        for (const distinct of [true,false]) {
            const options = {limit,neighbors:0,distinct};
            assert.deepEqual(await search(docs,[1],options),await reference.search([1],options));
        }
    }
    const hits = await search(docs,[1],{limit:4,neighbors:0});
    assert.deepEqual(hits.map(h=>h.documentIndex),[0,0,0,2]);
    assert.equal(hits[3].chunk.text,'A.');
});

test('plain documents share in-flight preparation, retry a failed request and reuse successful vectors',async()=>{
    const doc = await chunk('Spring tides.\n\nNeap tides.');
    assert.equal(doc.index,undefined);
    const query = [1,0,0];
    let calls = 0;
    const provider = async ts=>{
        if (++calls === 1) throw new Error('Provider unavailable');
        return ts.map(vectorFor);
    };
    await assert.rejects(search(doc,query),/embedBatch/);
    const attempt = ()=>search(doc,query,{embedBatch:provider});
    const failures = await Promise.allSettled([attempt(),attempt()]);
    assert.equal(calls,1);
    assert.ok(failures.every(f=>f.status==='rejected' && /Provider unavailable/.test(f.reason.message)));
    const [first,second] = await Promise.all([attempt(),attempt()]);
    assert.deepEqual(first,second);
    assert.deepEqual(await search([doc],query),first);
    assert.equal(calls,2);
    await search(doc,'tide');
    assert.equal(calls,3);
    const alternate = async ts=>ts.map(()=>[1,0]);
    assert.ok((await search(doc,[0,1],{embedBatch:alternate})).every(h=>h.score===0));
});

test('prepared search validates dimensions, skips empty sources, and supports additional routing keys',async()=>{
    await assert.rejects(chunk('one',{index:true}),/embedBatch/);
    await assert.rejects(chunk('one',{index:'yes'}),/boolean/);
    const embedBatch = async ts=>ts.map(vectorFor);
    const options = {index:true,embedBatch,returnEmbedding:false,maxChunkSize:9};
    const raw = '# One\n\nWater.\n\nRose.\n\n# Two\n\nPump.\n\nOil.';
    const doc = await chunk(raw,options);
    const empty = await chunk('',{index:true,embedBatch:assert.fail});
    const other = await chunk('two',{index:true,embedBatch:async ts=>ts.map(()=>[1])});
    assert.deepEqual(await search([],'unused',{embedBatch:assert.fail}),[]);
    assert.deepEqual(await search(empty,'unused',{embedBatch:assert.fail}),[]);
    assert.deepEqual(await search([doc,other],'unused',{limit:0,embedBatch:assert.fail}),[]);
    await assert.rejects(search([doc,other],'unused',{embedBatch:assert.fail}),/dimension/);
    const sameText = await chunk('two',options);
    await assert.rejects(createDocumentIndex([sameText,other]),/dimension/);
    await assert.rejects(search(doc,[0]),/dimension/);
    await assert.rejects(search(doc,[0,0,NaN]),/finite/);
    await assert.rejects(search(doc,[1,2,3],{limit:-1}),/limit/);
    await assert.rejects(search(doc,[1,2,3],{rerank:'false'}),/rerank must be a boolean/);
    await assert.rejects(search(doc,[1,2,3],{queryText:17}),/queryText must be a string/);
    await assert.rejects(search(doc,'a',false),/options in an object/);
    await assert.rejects(search(doc.chunks,[1,2,3]),/chunked document/);
    const reference = await createDocumentIndex([empty,doc],embedBatch,{includeSections:true,includeDocuments:true});
    const scoring = {sectionWeight:.2,documentWeight:.1,useContainedSections:true};
    const hits = await search([empty,doc],[0,1,0],scoring);
    assert.ok(hits.every(h=>h.documentIndex===1));
    assert.deepEqual(hits,await reference.search([0,1,0],scoring));
});

test('BM25 blends scores across the entire collection before the result limit',async()=>{
    const texts = ['common coal','common ember','rare rare','ocean swell'];
    const calls = [];
    const embedBatch = async inputs=>{
        calls.push(...inputs);
        return inputs.map(text=>text==='ocean swell' ? [0,1] : [1,0]);
    };
    const documents = await Promise.all(texts.map(text=>chunk(text,{sourceId:text,index:true,embedBatch})));
    documents.push(JSON.parse(JSON.stringify(documents[0])));
    const vector = [1,0], question = 'RARE_common_rare';
    const options = {limit:5,distinct:false};
    calls.length = 0;
    const hybrid = await search(documents,question,options);
    assert.deepEqual(calls,[question]);
    assert.deepEqual(hybrid.map(h=>h.documentIndex),[2,0,1,4,3]);
    assert.deepEqual(await search(documents,vector,{...options,queryText:question,rerank:true}),hybrid);
    const [first] = await search(documents,vector,{queryText:question,limit:1});
    assert.deepEqual(first,hybrid[0]);

    // Four distinct structural texts determine IDF. All five occurrences determine the z-scores.
    const common = Math.log(2), rare = Math.log(10/3) * 2.2 * 2 / 3.2;
    const mean = (3*common + rare) / 5;
    const deviation = Math.sqrt((3*(common-mean)**2 + (rare-mean)**2 + mean**2) / 5);
    assert.ok(Math.abs(first.score - (.85 * .5 + .15 * (rare-mean)/deviation)) < 1e-12);

    const dense = await search(documents,vector,options);
    assert.deepEqual(dense.map(h=>h.documentIndex),[0,1,2,4,3]);
    assert.deepEqual(await search(documents,question,{...options,rerank:false}),dense);
    for (const queryText of ['unknown','—','']) {
        assert.deepEqual(await search(documents,vector,{...options,queryText}),dense);
    }
    const index = await createDocumentIndex(documents,embedBatch);
    assert.deepEqual(await index.search(question,options),hybrid);
    assert.deepEqual(await index.search(question,{...options,rerank:false}),dense);
});

test('BM25 follows the displayed window and rebuilds corpus statistics when the collection changes',async()=>{
    const embedBatch = async inputs=>inputs.map(()=>[1]);
    const settings = {strategy:'pack',maxChunkSize:0,maxPassageSize:60,index:true,embedBatch};
    const unrelated = await chunk('Aside.',{...settings,sourceId:'a'});
    const neighbor = await chunk('North. Märke. South.',{...settings,sourceId:'b'});
    const docs = [unrelated];
    const question = 'MÄRKE', vector = [1];
    const options = {queryText:question,distinct:false,limit:10};
    assert.equal((await search(docs,vector,options))[0].score,1);
    docs.push(neighbor);
    const core = await search(docs,vector,{...options,neighbors:0});
    assert.equal(core[0].chunk.text,'Märke.');
    const expanded = await search(docs,vector,options);
    const north = expanded.find(h=>h.chunk.text==='North.');
    assert.ok(north.passage.text.includes('Märke.'));
    assert.ok(north.score>expanded.find(h=>h.sourceId==='a').score);
    assert.deepEqual(await search(docs,vector,{...options,neighbors:0}),core);

    docs.reverse();
    assert.deepEqual(await search(docs,vector,options),await (await createDocumentIndex(docs)).search(vector,options));
    assert.equal((await search(docs,vector,options))[0].documentIndex,0);
    docs[0] = JSON.parse(JSON.stringify(await chunk('East.',{...settings,sourceId:'c'})));
    assert.deepEqual(await search(docs,vector,options),await search(docs,vector,{...options,rerank:false}));
});
