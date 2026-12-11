import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join,basename,relative} from 'node:path';
import {endianness} from 'node:os';
import {openReplay,model,dimension} from './encoder.mjs';
import {here,hash,readJSON,writeJSON,freezeJSON} from './window-baseline-common.mjs';
import {dot} from './attention-context-adapter.mjs';

const cache=join(here,'.cache'),owned=join(cache,'window-baseline/embeddings');
const history=['openai-embeddings','html-parser/format-comparison/heading-embedding-cache',
    'passage-reranking/new-vectors','paragraph-ranking/vectors','bounded-passages/vectors','context-reweight/embeddings'];
const suffix='.text-embedding-3-small-1536.inputs';
const digest=v=>hash(Buffer.from(v.buffer,v.byteOffset,v.byteLength));
async function files(dir) {
    let entries;try{entries=await readdir(dir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
    const out=[];
    for(const e of entries.sort((a,b)=>a.name<b.name?-1:1))
        if(e.isDirectory())out.push(...await files(join(dir,e.name)));
        else if(e.name.endsWith('.f32'+suffix))out.push(join(dir,e.name));
    return out;
}
async function recover(wanted,roots) {
    assert.equal(endianness(),'LE');
    const found=new Map();
    for(const dir of roots)for(const path of await files(dir)) {
        const inputs=await readJSON(path),hits=[];
        inputs.forEach((t,i)=>{if(typeof t==='string'&&wanted.has(t)&&!found.has(t))hits.push([t,i]);});
        if(!hits.length)continue;
        assert.equal(basename(path),hash(JSON.stringify([model,dimension,inputs]))+'.f32'+suffix);
        const bytes=await readFile(path.slice(0,-suffix.length)),payload=bytes.subarray(64);
        assert.equal(payload.length,inputs.length*dimension*4);assert.equal(hash(payload),bytes.toString('ascii',0,64));
        for(const [t,row] of hits) {
            const vector=new Float32Array(payload.buffer,payload.byteOffset+row*dimension*4,dimension).slice();
            assert.ok(vector.every(Number.isFinite));
            found.set(t,{vector,digest:digest(vector),origin:relative(cache,path),row});
        }
    }
    return found;
}
export async function embedWindows(ctx,items,tokenizer,fold) {
    const required=new Map(),local=[];
    for(const item of items)for(const w of item.windows.windows.values()) {
        if(w.vector){local.push([w.source,hash(w.text),digest(Float32Array.from(w.vector))]);continue;}
        assert.ok(tokenizer.countTokens(w.text)<=ctx.protocol.windowTokens,'Oversized core must reuse its historical embedding');
        if(!required.has(w.text))required.set(w.text,[]);
        required.get(w.text).push(w);
    }
    const found=await recover(required,history.map(d=>join(cache,d))),historical=found.size;
    const replay=await recover(new Map([...required].filter(([t])=>!found.has(t))),[owned]);
    for(const [t,v] of replay)found.set(t,v);
    const missing=[...required.keys()].filter(t=>!found.has(t)),planned=missing.map(t=>({hash:hash(t),tokens:tokenizer.countTokens(t)}));
    const allowance=planned.reduce((s,x)=>s+x.tokens,0),target=join(ctx.directory,'budget-'+fold+'.json');
    let budget;
    try{budget=await readJSON(target);}catch(e){
        if(e.code!=='ENOENT')throw e;
        let prior=0;
        for(const name of await readdir(ctx.directory))if(name.startsWith('budget-')&&name.endsWith('.json'))
            prior+=(await readJSON(join(ctx.directory,name))).allowance;
        assert.ok(prior+allowance<=ctx.protocol.embedding.hardTokenCeiling);
        budget={fold,allowance,planned,required:[...required.keys()].map(hash),local,historicalHits:historical,
            ownedHits:replay.size,precedence:history,priorAllowances:prior};
        await freezeJSON(target,budget);
    }
    assert.deepEqual(budget.required,[...required.keys()].map(hash));assert.deepEqual(budget.local,local);
    const allow=new Set(budget.planned.map(p=>p.hash));assert.ok(missing.every(t=>allow.has(hash(t))));
    assert.ok(allowance<=budget.allowance);
    console.log(fold,'embedding budget',JSON.stringify({required:required.size,historical,owned:replay.size,
        newInputs:missing.length,maxNewTokens:allowance}));
    const encoder=await openReplay(undefined,owned,{lengthSafe:false,concurrency:3,maxNewTokens:allowance});
    try{
        if(missing.length) {
            const vectors=await encoder.embed(missing);
            missing.forEach((t,i)=>found.set(t,{vector:vectors[i],digest:digest(vectors[i]),origin:'new-owned-cache'}));
        }
        for(const [text,ws] of required)for(const w of ws)w.vector=found.get(text).vector;
        const out={stats:encoder.stats,budgetSHA256:hash(await readFile(target)),
            inputs:[...found].map(([text,v])=>({hash:hash(text),digest:v.digest,origin:v.origin,row:v.row}))};
        await writeJSON(join(ctx.directory,'embeddings-'+fold+'.json'),out);
        return out;
    }finally{encoder.close();}
}
export async function audit(ctx,items,tokenizer) {
    const target=join(ctx.directory,'drift-audit.json');
    try{const saved=await readJSON(target);assert.ok(saved.passed);return saved;}catch(e){if(e.code!=='ENOENT')throw e;}
    const domains=new Set(),rows=[];
    for(const item of items) {
        if(domains.has(item.spec.domain)||!item.questions.length)continue;
        const own=new Map(item.doc.index.embeddings),core=item.doc.chunks.find(c=>
            c.layout==='semantic'&&tokenizer.countTokens(c.text)<=512&&own.has(c.text));
        if(!core)continue;domains.add(item.spec.domain);
        rows.push({domain:item.spec.domain,kind:'core',text:core.text,old:own.get(core.text)},
            {domain:item.spec.domain,kind:'query',text:item.questions[0].text,old:item.questions[0].vector});
    }
    assert.equal(domains.size,7);
    const texts=[...new Set(rows.map(r=>r.text))],allowance=texts.reduce((s,t)=>s+tokenizer.countTokens(t),0);
    await freezeJSON(join(ctx.directory,'budget-audit.json'),{allowance,inputs:texts.map(hash)});
    const encoder=await openReplay(undefined,join(ctx.directory,'audit-embeddings'),{maxNewTokens:allowance});
    try{
        const fresh=await encoder.embed(texts),map=new Map(texts.map((t,i)=>[t,fresh[i]]));
        const results=rows.map(r=>({domain:r.domain,kind:r.kind,input:hash(r.text),
            cosine:dot(ctx.index.unit(r.old,dimension),ctx.index.unit(map.get(r.text),dimension))}));
        const result={passed:results.every(r=>r.cosine>=.9999),results,stats:encoder.stats};
        await writeJSON(target,result);assert.ok(result.passed,'Embedding drift audit failed');
        console.log('Fresh embedding audit passed; minimum cosine',Math.min(...results.map(r=>r.cosine)));
        return result;
    }finally{encoder.close();}
}
