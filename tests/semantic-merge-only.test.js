import assert from 'node:assert/strict';
import test from 'node:test';
import {chunk,createDocumentIndex,getChunkPassage,search} from '../src/index.js';

const countTokens=s=>s.length;
const topics=texts=>texts.map(s=>[/keys|tokens|Access/u.test(s)?1:0,/barley|crops|Farming/u.test(s)?1:0]);
const parallel=texts=>texts.map(()=>[1,0]);
const keys='Rotate signing keys. Revoke expired tokens. '.repeat(4).trim();
const crops='Harvest barley. Water the crops. '.repeat(4).trim();
const cases=body=>[['text',body],['markdown',body],['html',body.split('\n\n').map(p=>'<p>'+p+'</p>').join('')]];

test('semantic preserves coherent original blocks above the merge target and splits real topic changes',async()=>{
    for (const [format,raw] of cases(keys+'\n\n'+crops)) {
        const calls=[];
        const doc=await chunk(raw,{format,strategy:'semantic',sizeUnit:'tokens',countTokens,maxChunkSize:30,
            maxPassageSize:45,embedBatch:texts=>{calls.push(...texts);return topics(texts);},index:true,returnEmbedding:true});
        const cores=doc.chunks.filter(c=>c.layout==='semantic');
        assert.deepEqual(cores.map(c=>c.text.trim()),[keys,crops]);
        assert.ok(cores.every(c=>c.text.length>45 && c.embedding && !c.tokenLimitExceeded));
        assert.ok(calls.includes(keys) && calls.includes(crops)); // Large boundary inputs are scored.
        assert.ok(doc.chunks.filter(c=>c.layout==='blocks').every(c=>c.text.length<=30));
        for (const c of cores) for (const r of c.citations) {
            assert.equal(raw.slice(r.start,r.end),c.text.slice(r.outputStart,r.outputEnd));
        }
        for (const i of doc.chunks.keys()) if(doc.chunks[i].layout==='semantic') {
            assert.equal(getChunkPassage(doc,i).text,doc.chunks[i].text);
        }
        const hits=await search(doc,[1,0],{limit:100,distinct:false});
        assert.ok(hits.some(h=>h.chunk.layout==='semantic' && h.chunk.text.trim()===keys && h.passage.text===h.chunk.text));
        const saved=JSON.parse(JSON.stringify(doc));
        assert.deepEqual(await search(saved,[1,0],{limit:100,distinct:false,countTokens}),hits);
    }
});

test('a passage target cannot change cores or source nodes, including default semantic sizing',async()=>{
    for (const [format,raw] of cases(keys+'\n\n'+keys)) {
        for (const strategy of ['blocks','pack','semantic']) for (const sizing of [
            {},{maxChunkSize:30},{sizeUnit:'tokens',countTokens},{sizeUnit:'tokens',countTokens,maxChunkSize:30}
        ]) {
            const options={...sizing,format,strategy,embedBatch:parallel,returnEmbedding:false};
            const a=await chunk(raw,{...options,maxPassageSize:10});
            const b=await chunk(raw,{...options,maxPassageSize:500});
            assert.deepEqual(a.chunks,b.chunks);
            assert.deepEqual(a.nodes,b.nodes);
            if (strategy==='semantic') assert.equal(a.chunks.filter(c=>c.layout==='semantic').length,1);
        }
    }
});

test('the semantic merge target still controls grouping after a topic cut',async()=>{
    const raw='Rotate keys. Revoke tokens. Harvest barley.';
    const options={strategy:'semantic',sizeUnit:'tokens',countTokens,embedBatch:topics,returnEmbedding:false,joinParagraphs:false};
    const small=await chunk(raw,{...options,maxChunkSize:15});
    const large=await chunk(raw,{...options,maxChunkSize:30});
    assert.deepEqual(small.chunks.filter(c=>c.layout==='semantic').map(c=>c.text),['Rotate keys.','Revoke tokens.','Harvest barley.']);
    assert.deepEqual(large.chunks.filter(c=>c.layout==='semantic').map(c=>c.text),['Rotate keys. Revoke tokens.','Harvest barley.']);
});

test('passage targets change added context while keeping cores intact',async()=>{
    const raw='First line.\n\nSecond line.\n\nThird line.';
    const options={strategy:'pack',maxChunkSize:12};
    const narrow=await chunk(raw,{...options,maxPassageSize:12});
    const wide=await chunk(raw,{...options,maxPassageSize:80});
    assert.deepEqual(narrow.chunks,wide.chunks);
    assert.equal(getChunkPassage(narrow,1).text,narrow.chunks[1].text);
    assert.equal(getChunkPassage(wide,1).text,raw);
});

test('JSON and delimited structural splitting also ignore the passage target',async()=>{
    for (const [raw,options] of [
        ['[{"message":"Rotate signing keys. Revoke expired tokens."},{"message":"Harvest barley."}]',{format:'json'}],
        [keys+'\n'+crops,{separator:'\n'}]
    ]) {
        const sizing={...options,sizeUnit:'tokens',countTokens,maxChunkSize:30};
        const a=await chunk(raw,{...sizing,maxPassageSize:10});
        const b=await chunk(raw,{...sizing,maxPassageSize:500});
        assert.deepEqual(a.chunks,b.chunks);
        assert.deepEqual(a.nodes,b.nodes);
        assert.ok(a.chunks.some(c=>c.text.length>10));
        for (const i of a.chunks.keys()) if(a.chunks[i].text.length>10) assert.equal(getChunkPassage(a,i).text,a.chunks[i].text);
    }
});

test('semantic rendering does not reintroduce size cuts in structured leaves or expose omissions',async()=>{
    const raw='# Access\n\n<!-- hidden -->\n\n> '+keys+'\n\n~~~text\n'+keys+'\n~~~\n\n# Farming\n\n'+crops;
    const doc=await chunk(raw,{format:'markdown',strategy:'semantic',maxChunkSize:8,maxPassageSize:12,
        embedBatch:parallel,index:true,returnEmbedding:false});
    const cores=doc.chunks.filter(c=>c.layout==='semantic');
    assert.ok(cores.some(c=>c.text.includes('> '+keys)));
    assert.ok(cores.some(c=>c.text.includes('~~~text\n'+keys+'\n~~~')));
    assert.ok(cores.every(c=>!c.text.includes('hidden') && !(c.text.includes(keys) && c.text.includes(crops))));
    for(const c of cores) for(const r of c.citations) assert.equal(raw.slice(r.start,r.end),c.text.slice(r.outputStart,r.outputEnd));
    const index=await createDocumentIndex(doc,parallel);
    assert.ok((await index.search([1,0],{limit:100,distinct:false})).some(h=>h.chunk.layout==='semantic'));
});
