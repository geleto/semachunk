// A bi-encoder control embeds literal reader windows once; queries retain their frozen vectors.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cache, sha256 } from './corpora.mjs';
import { dimension, model, openReplay } from './encoder.mjs';

const root=join(cache,'passage-reranking');
const directory=join(root,'corpus');
const folds=process.argv.slice(2);
const store=join(root,'window-vectors');
await mkdir(store,{recursive:true});
const bank=await openReplay(undefined,join(store,'provider'),{concurrency:4,lengthSafe:true});
try {
    for(const fold of folds) {
        const inputs=new Map(), known=new Map();
        const folders=(await readdir(directory)).filter(k=>k.includes('-'+fold));
        assert.ok(folders.length);
        for(const key of folders) {
            const dir=join(directory,key);
            for(const name of (await readdir(dir)).filter(k=>k.endsWith('.json.gz'))) {
                const doc=JSON.parse(gunzipSync(await readFile(join(dir,name))));
                const bytes=await readFile(join(dir,name.replace('.json.gz','.f32')));
                assert.equal(sha256(bytes),doc.vectorHash);
                for(const c of [...doc.layouts.blocks,...doc.layouts.semantic]) {
                    const text=doc.views[c.bare].text;
                    known.set(sha256(text),bytes.subarray(c.v*dimension*4,(c.v+1)*dimension*4));
                }
                for(const c of [...doc.layouts.blocks,...doc.layouts.semantic,...doc.joins]) {
                    const text=doc.views[c.win].text;
                    inputs.set(sha256(text),text);
                }
            }
        }
        const missing=[...inputs.keys()].filter(h=>!known.has(h));
        const start=bank.stats.apiInputTokens;
        for(let i=0;i<missing.length;i+=160) {
            const keys=missing.slice(i,i+160), vs=await bank.embed(keys.map(h=>inputs.get(h)));
            keys.forEach((h,j)=>known.set(h,Buffer.from(vs[j].buffer,vs[j].byteOffset,vs[j].byteLength)));
        }
        const keys=[...inputs.keys()], bytes=Buffer.concat(keys.map(h=>known.get(h)));
        await writeFile(join(store,fold+'.f32'),bytes);
        await writeFile(join(store,fold+'.json'),JSON.stringify({model,dimension,keys,vectorHash:sha256(bytes),
            distinctWindows:keys.length,requested:missing.length,newTokens:bank.stats.apiInputTokens-start}));
        console.log(fold,keys.length,'windows;',bank.stats.apiInputTokens-start,'new tokens');
    }
} finally {bank.close();}
