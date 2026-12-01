import assert from 'node:assert/strict';
import test from 'node:test';
import {get_encoding} from 'tiktoken';
import {chunk,search} from '../src/index.js';

const sentences=doc=>doc.nodes.filter(n=>n.type==='sentence').map(n=>n.text);
const split=async(text,options={})=>(await chunk(text,{strategy:'pack',maxChunkSize:0,...options})).chunks.map(c=>c.text);

test('long sentences prefer punctuation over a later space, and preserve fitting sentences',async()=>{
    for (const mark of [':',';',"'",'"',',','-','\u2013','\u2014','\u2019','/']) {
        const text='alpha'+mark+' beta gamma delta epsilon';
        assert.deepEqual(await split(text,{maxSentenceSize:20}),['alpha'+mark,'beta gamma delta','epsilon']);
        assert.deepEqual(await split('alpha'+mark+' beta',{maxSentenceSize:20}),['alpha'+mark+' beta']);
    }
    assert.deepEqual(await split('alpha: beta; gamma delta epsilon',{maxSentenceSize:20}),['alpha: beta;','gamma delta epsilon']);
});

test('sentence splitting falls back to spaces, then direct cuts without adding spaces',async()=>{
    assert.deepEqual(await split('alpha beta gamma delta',{maxSentenceSize:12}),['alpha beta','gamma delta']);
    const raw='abcdefghijklmnop';
    assert.deepEqual(await split(raw,{maxSentenceSize:5}),['abcde','fghij','klmno','p']);
    for (const strategy of ['pack','blocks']) for (const sizeUnit of ['characters','tokens']) {
        const doc=await chunk(raw,{strategy,sizeUnit,countTokens:s=>s.length,maxSentenceSize:5,maxChunkSize:12});
        assert.deepEqual(doc.chunks.map(c=>c.text),['abcdefghij','klmnop']);
        for (const c of doc.chunks) for (const r of c.citations) {
            assert.equal(raw.slice(r.start,r.end),c.text.slice(r.outputStart,r.outputEnd));
        }
    }
});

test('the sentence default is 512, independent of chunk and passage sizes, and Infinity disables it',async()=>{
    const raw='a'.repeat(513);
    assert.deepEqual(await split(raw),['a'.repeat(512),'a']);
    assert.deepEqual(await split(raw,{maxSentenceSize:Infinity}),[raw]);
    const a=await chunk(raw,{maxChunkSize:100,maxPassageSize:10});
    const b=await chunk(raw,{maxChunkSize:1000,maxPassageSize:1000});
    assert.deepEqual(sentences(a),['a'.repeat(512),'a']);
    assert.deepEqual(sentences(a),sentences(b));
    assert.equal(b.chunks.length,1); // Sentence pieces can be merged into a larger chunk.
    for (const bad of [0,-1,1.5,NaN,-Infinity,'12',null]) {
        await assert.rejects(chunk('',{maxSentenceSize:bad}),/maxSentenceSize/);
    }
});

test('sentence size uses the selected tokenizer and validates its result',async()=>{
    const countTokens=s=>s.trim().split(/\s+/u).filter(Boolean).length;
    const doc=await chunk('alpha, beta gamma delta epsilon zeta',{sizeUnit:'tokens',countTokens,
        maxChunkSize:Infinity,maxSentenceSize:3});
    assert.deepEqual(sentences(doc),['alpha,','beta gamma delta','epsilon zeta']);
    const encoding=get_encoding('cl100k_base');
    try {
        const countTokens=s=>encoding.encode_ordinary(s).length;
        const raw='a'.repeat(600);
        assert.deepEqual(sentences(await chunk(raw,{sizeUnit:'tokens',countTokens,maxChunkSize:Infinity})),[raw]);
        const long='Internationalization: '+('multilingual \u6771\u4eac \ud83c\udf0d; ').repeat(12);
        const sized=await chunk(long,{sizeUnit:'tokens',countTokens,maxChunkSize:Infinity,maxSentenceSize:10});
        assert.ok(sentences(sized).length>1);
        assert.ok(sentences(sized).every(s=>countTokens(s)<=10 && s.isWellFormed()));
    } finally {encoding.free();}
    for (const value of [-1,NaN,1.5]) {
        await assert.rejects(chunk('words',{sizeUnit:'tokens',countTokens:()=>value,maxSentenceSize:3}),/countTokens/);
    }
    const nonadditive=await chunk('abcd',{sizeUnit:'tokens',countTokens:s=>s==='abcd'?1:s.length,
        maxChunkSize:Infinity,maxSentenceSize:1});
    assert.deepEqual(sentences(nonadditive),['abcd']);
});

test('direct sentence cuts preserve Unicode code points even below their indivisible width',async()=>{
    const raw='a\ud83c\udf0dbc\ud83c\udf0dd';
    for (const maxSentenceSize of [1,2,3]) {
        const parts=await split(raw,{maxSentenceSize});
        assert.equal(parts.join(''),raw);
        assert.ok(parts.every(s=>s.isWellFormed() && (s.length<=maxSentenceSize || [...s].length===1)));
    }
});

test('token sentence sizing avoids repeatedly counting a long remaining suffix',async()=>{
    const raw='x'.repeat(40000);
    let inspected=0;
    const doc=await chunk(raw,{sizeUnit:'tokens',countTokens:s=>{inspected+=s.length;return s.length;},
        maxChunkSize:Infinity,maxSentenceSize:128});
    assert.ok(sentences(doc).every(s=>s.length<=128));
    assert.equal(sentences(doc).join(''),raw);
    assert.ok(inspected<64*raw.length,'Tokenizer work should grow with the input, not its squared length');
});

test('plain text, Markdown and HTML expose the bounded sentence units to semantic scoring',async()=>{
    const body='apples, rockets rockets rockets';
    for (const format of ['text','markdown','html']) {
        const raw=format==='html'?'<p>'+body+'</p>':body, inputs=[];
        const doc=await chunk(raw,{format,strategy:'semantic',maxSentenceSize:9,maxChunkSize:Infinity,
            maxPassageSize:5,index:true,returnEmbedding:false,
            embedBatch:texts=>{inputs.push(...texts);return texts.map(t=>t.trim()==='apples,'?[1,0]:[0,1]);}});
        assert.deepEqual(sentences(doc),['apples,','rockets','rockets','rockets']);
        assert.ok(inputs.some(s=>s.trim()==='apples,') && inputs.some(s=>s.trim()==='rockets'));
        assert.deepEqual(doc.chunks.filter(c=>c.layout==='semantic').map(c=>c.text.trim()),['apples,','rockets rockets rockets']);
        for (const c of doc.chunks) for (const r of c.citations) {
            assert.equal(raw.slice(r.start,r.end),c.text.slice(r.outputStart,r.outputEnd));
        }
        assert.ok((await search(doc,[1,0],{distinct:false})).some(h=>h.chunk.text.trim()==='apples,'));
    }
});

test('Markdown inline atoms stay whole when they fit, and oversized atoms can be divided',async()=>{
    const doc=await chunk('one [two](url) three four',{format:'markdown',maxChunkSize:0,maxSentenceSize:12});
    assert.deepEqual(sentences(doc),['one','[two](url)','three four']);
    const source='`'+'a'.repeat(30)+'`';
    const divided=await chunk(source,{format:'markdown',maxChunkSize:0,maxSentenceSize:10});
    assert.ok(sentences(divided).every(s=>s.length<=10));
    assert.equal(divided.chunks.map(c=>c.text).join(''),source);
    const formatted=await chunk('**alpha: beta gamma delta epsilon**',{format:'markdown',maxChunkSize:0,maxSentenceSize:20});
    assert.deepEqual(sentences(formatted),['**alpha:','beta gamma delta','epsilon**']);
});

test('HTML sentence cuts retain entity citations and plain packing supports filtered sentences',async()=>{
    const raw='<p>alpha&quot; beta gamma delta epsilon</p>';
    const doc=await chunk(raw,{format:'html',maxChunkSize:0,maxSentenceSize:20});
    const first=doc.nodes.find(n=>n.type==='sentence');
    assert.equal(first.text,'alpha"');
    assert.ok(first.citations.some(r=>raw.slice(r.start,r.end)==='&quot;' && first.text.slice(r.outputStart,r.outputEnd)==='"'));
    assert.deepEqual(await split('123. alpha beta gamma',{maxSentenceSize:10,excludeNonLetterSentences:true}),['alpha beta','gamma']);
});

test('sentence filtering retains numeric fragments of an original sentence with letters',async()=>{
    const body='Invoice: '+'1234567890'.repeat(5)+'.';
    for (const format of ['text','markdown','html']) for (const strategy of ['blocks','pack','semantic']) {
        const raw=format==='html'?'<p>123!</p><p>'+body+'</p>':'123!\n\n'+body;
        const doc=await chunk(raw,{format,strategy,maxChunkSize:0,maxSentenceSize:8,
            excludeNonLetterSentences:true,embedBatch:texts=>texts.map(()=>[1]),returnEmbedding:false});
        const shown=doc.chunks.filter(c=>c.layout===strategy).map(c=>c.text).join('').replace(/\s+/gu,'');
        assert.equal(shown,body.replace(/\s+/gu,''),format+'/'+strategy);
    }
});
