// Replay every independent query and compare the actual returned text as well as its citations.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chunk, search } from '../src/index.js';
import { sourceSpans } from '../src/citations.js';
import { cache, sha256 } from './corpora.mjs';
import { dimension, openReplay } from './encoder.mjs';

const strategy=process.argv[2];
assert.ok(['blocks','semantic'].includes(strategy));
assert.ok(process.argv[3]===undefined || process.argv[3]==='bm25');
const root=join(cache,'passage-reranking');
const read=async file=>JSON.parse(await readFile(file));
const zipped=async file=>JSON.parse(gunzipSync(await readFile(file)));
const registry=await read(join(root,'new-data/manifest.json'));
const bank=await openReplay(undefined,join(root,'new-vectors'),{lengthSafe:true,concurrency:3});
const documents=new Map(),queries=new Map();
try {
    for(const key of Object.keys(registry)) {
        const {docs}=await read(join(root,'new-data',key+'.json'));
        for(const [i,src] of docs.entries()) {
            const stem=join(root,'corpus',key,String(i)),ix=await zipped(stem+'.json.gz');
            const bytes=await readFile(stem+'.f32');
            assert.equal(sha256(bytes),ix.vectorHash);
            assert.equal(ix.id,src.id);
            const doc=await chunk(src.raw,{sourceId:src.id,format:src.format,strategy,sizeUnit:'tokens',
                countTokens:bank.countTokens,embedBatch:bank.embed,index:true,returnEmbedding:false});
            documents.set(src.id,doc);
            for(const q of ix.qs) {
                const v=new Float32Array(bytes.buffer,bytes.byteOffset+q.v*dimension*4,dimension).slice();
                queries.set(JSON.stringify([src.id,q.id]),v);
            }
        }
    }
    const all=[...documents.values()];
    const modes=process.argv[3]==='bm25'?[false,true]:[false];
    for(const bm25 of modes) {
        const directory=bm25?join(root,'hybrid-shortlists'):root;
        for(const scope of ['replication','shared-replication']) {
            const data=await zipped(join(directory,scope+'-shortlist.json.gz'));
            for(const q of data.questions) {
                const [,source,id]=q.id;
                const docs=scope==='replication'?documents.get(source):all;
                const options=bm25?{queryText:q.text}:{queryText:q.text,rerank:false};
                const hits=await search(docs,queries.get(JSON.stringify([source,id])),options);
                const expected=q.lists[strategy].slice(0,5).map(([i])=>data.views[i]);
                assert.equal(hits.length,expected.length);
                hits.forEach((h,i)=>{
                    const v=expected[i];
                    assert.equal(h.sourceId,v.source,scope+' '+id);
                    assert.deepEqual(sourceSpans(h.context),v.raw,scope+' '+id+' rank '+(i+1));
                    assert.equal(h.context.text,data.passages[v.text]);
                    assert.equal(bank.countTokens(h.context.text),v.tokens);
                });
            }
            console.log(strategy,bm25?'BM25':'dense',scope,data.questions.length,'public top fives matched');
        }
    }
} finally {bank.close();}
