import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join,relative,basename} from 'node:path';
import {endianness} from 'node:os';
import {openReplay,model,dimension} from './encoder.mjs';
import {here,hash,readJSON,writeJSON,freezeJSON} from './context-reweight-common.mjs';
import {dot} from './attention-context-adapter.mjs';

const cache=join(here,'.cache'),owned=join(cache,'context-reweight/embeddings');
const suffix='.text-embedding-3-small-1536.inputs';
const history=['openai-embeddings','html-parser/format-comparison/heading-embedding-cache',
    'passage-reranking/new-vectors','paragraph-ranking/vectors','bounded-passages/vectors'];
async function files(directory) {
    let entries;try{entries=await readdir(directory,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
    const out=[];
    for(const e of entries.sort((a,b)=>a.name<b.name?-1:1)) {
        if(e.isDirectory())out.push(...await files(join(directory,e.name)));
        else if(e.name.endsWith('.f32'+suffix))out.push(join(directory,e.name));
    }
    return out;
}
function digest(v){return hash(Buffer.from(v.buffer,v.byteOffset,v.byteLength));}
async function recover(wanted,roots) {
    assert.equal(endianness(),'LE');
    const found=new Map();
    for(const root of roots)for(const path of await files(root)) {
        const inputs=await readJSON(path),hits=[];
        inputs.forEach((t,i)=>{if(typeof t==='string'&&wanted.has(t)&&!found.has(t))hits.push([t,i]);});
        if(!hits.length)continue;
        assert.equal(hash(JSON.stringify([model,dimension,inputs]))+'.f32'+suffix,basename(path));
        const bytes=await readFile(path.slice(0,-suffix.length)),payload=bytes.subarray(64);
        assert.equal(payload.length,inputs.length*dimension*4);assert.equal(hash(payload),bytes.toString('ascii',0,64));
        for(const [text,row] of hits) {
            const vector=new Float32Array(payload.buffer,payload.byteOffset+row*dimension*4,dimension).slice();
            assert.ok(vector.every(Number.isFinite));
            found.set(text,{vector,origin:relative(cache,path),row,digest:digest(vector)});
        }
    }
    return found;
}
export async function embedWindows(ctx,items,tokenizer,phase) {
    const required=new Map(),local=[];
    for(const item of items)for(const w of item.adapter.windows.values()) {
        if(w.vector){local.push([w.source,w.chunk,w.key,hash(w.text),digest(Float32Array.from(w.vector))]);continue;}
        if(!required.has(w.text))required.set(w.text,[]);
        required.get(w.text).push(w);
    }
    // Historical banks always precede this experiment's own cache.
    const found=await recover(required,history.map(p=>join(cache,p)));
    const historicalCount=found.size;
    const unresolved=new Map([...required].filter(([t])=>!found.has(t)));
    const replayed=await recover(unresolved,[owned]);
    for(const [t,v] of replayed)found.set(t,v);
    const missing=[...required.keys()].filter(t=>!found.has(t));
    const planned=missing.map(t=>({hash:hash(t),tokens:tokenizer.countTokens(t)}));
    const allowance=planned.reduce((n,x)=>n+x.tokens,0);
    const budgetPath=join(ctx.directory,'budget-'+phase+'.json');
    let budget;
    try{budget=await readJSON(budgetPath);}catch(e){
        if(e.code!=='ENOENT')throw e;
        let priorBudget=0;
        for(const name of await readdir(ctx.directory))if(name.startsWith('budget-')&&name.endsWith('.json'))
            priorBudget+=(await readJSON(join(ctx.directory,name))).allowance;
        assert.ok(priorBudget+allowance<=ctx.protocol.embedding.hardTokenCeiling,'Experiment token ceiling exceeded');
        budget={phase,uniqueRequired:required.size,localOccurrences:local.length,historicalHits:historicalCount,
            experimentCacheHits:replayed.size,allowance,planned,requiredHashes:[...required.keys()].map(hash),
            localDigests:local,precedence:history,priorAllowances:priorBudget};
        await freezeJSON(budgetPath,budget);
    }
    assert.deepEqual(budget.requiredHashes,[...required.keys()].map(hash));
    assert.deepEqual(budget.localDigests,local);
    const allowed=new Set(budget.planned.map(p=>p.hash));
    assert.ok(missing.every(t=>allowed.has(hash(t))));
    assert.ok(allowance<=budget.allowance);
    console.log(phase,'embedding budget:',JSON.stringify({required:required.size,historicalHits:historicalCount,
        replayHits:replayed.size,newInputs:missing.length,maxNewTokens:allowance,frozenAllowance:budget.allowance}));
    const encoder=await openReplay(undefined,owned,{lengthSafe:false,concurrency:3,maxNewTokens:allowance});
    try {
        if(missing.length) {
            const vectors=await encoder.embed(missing);
            missing.forEach((t,i)=>found.set(t,{vector:vectors[i],origin:'new-owned-cache',digest:digest(vectors[i])}));
        }
        for(const [text,windows] of required)for(const w of windows)w.vector=found.get(text).vector;
        const result={phase,budget:hash(await readFile(budgetPath)),stats:encoder.stats,
            inputs:[...found].map(([t,v])=>({hash:hash(t),digest:v.digest,origin:v.origin,row:v.row})),
            fallbacks:items.reduce((a,i)=>({oversize:a.oversize+i.adapter.stats.oversize,
                withoutContext:a.withoutContext+i.adapter.stats.withoutContext}),{oversize:0,withoutContext:0})};
        await writeJSON(join(ctx.directory,'embeddings-'+phase+'.json'),result);
        return result;
    }finally{encoder.close();}
}
export async function audit(ctx,items,tokenizer) {
    const target=join(ctx.directory,'drift-audit.json');
    try{const saved=await readJSON(target);assert.ok(saved.passed);return saved;}catch(e){if(e.code!=='ENOENT')throw e;}
    const domains=new Set(),rows=[];
    for(const item of items) {
        if(domains.has(item.spec.domain)||!item.questions.length)continue;
        const core=item.adapter.entries.find(e=>e.chunk.layout==='semantic'&&tokenizer.countTokens(e.chunk.text)<=512);
        if(!core)continue;domains.add(item.spec.domain);
        rows.push({domain:item.spec.domain,kind:'core',text:core.chunk.text,old:item.adapter.vectors[core.key]},
            {domain:item.spec.domain,kind:'query',text:item.questions[0].text,old:item.questions[0].vector});
    }
    assert.ok(domains.size>=5);
    const texts=[...new Set(rows.map(r=>r.text))],allowance=texts.reduce((n,t)=>n+tokenizer.countTokens(t),0);
    await freezeJSON(join(ctx.directory,'budget-audit.json'),{allowance,inputs:texts.map(hash)});
    const auditDirectory=join(cache,'context-reweight',ctx.protocol.embedding.auditCache);
    const original=await readJSON(join(auditDirectory,'../drift-audit.json'));
    const encoder=await openReplay(undefined,auditDirectory,{maxNewTokens:0});
    try{
        const fresh=await encoder.embed(texts),map=new Map(texts.map((t,i)=>[t,fresh[i]]));
        const results=rows.map(r=>({domain:r.domain,kind:r.kind,inputHash:hash(r.text),
            cosine:dot(ctx.index.unit(r.old,dimension),ctx.index.unit(map.get(r.text),dimension))}));
        const passed=results.every(r=>r.cosine>=.9999),result={passed,results,stats:original.stats,
            replayStats:encoder.stats,amendment:ctx.protocol.embedding.auditAmendment};
        await writeJSON(target,result);assert.ok(passed,'Embedding model drift prevents fair cached-vector comparison');
        console.log('Embedding drift audit passed:',rows.length,'inputs; minimum cosine',Math.min(...results.map(r=>r.cosine)));
        return result;
    }finally{encoder.close();}
}
