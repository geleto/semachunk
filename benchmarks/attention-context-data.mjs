import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {endianness} from 'node:os';
import {alignWhitespace,sourceSpans} from '../src/citations.js';
import {canonicalMapper,sourceOptions} from './bounded-source.mjs';
import {openTokenizer} from './encoder.mjs';
import {hash,here,readJSON,readGzip,freezeJSON} from './attention-context-common.mjs';

const cache=join(here,'.cache'), dimension=1536, model='text-embedding-3-small', rowBytes=dimension*4;
export const archives=['paragraph-ranking','blocks-retrieval','blocks-retrieval/384','blocks-retrieval/512',
    'hierarchy-probes/indexes','bounded-passages','structural-limits','structural-upper-controls'];
export function vectorRow(bytes,i) {
    assert.ok(Number.isInteger(i) && i>=0 && (i+1)*rowBytes<=bytes.length);
    return new Float32Array(bytes.buffer,bytes.byteOffset+i*rowBytes,dimension);
}
export async function snapshot(stem) {
    const ix=await readGzip(stem+'.json.gz'),bytes=await readFile(stem+'.f32');
    assert.equal(hash(bytes),ix.vectorHash??ix.vectorSHA256??ix.hash,stem);
    assert.equal(ix.model??model,model); assert.equal(ix.dimension??dimension,dimension);
    return {ix,bytes};
}
export async function sourceItems(fold) {
    const registry={...await readJSON(join(cache,'context-mixtures/data/manifest.json')),
        ...await readJSON(join(cache,'paragraph-ranking/holdout-data/manifest.json')),
        ...await readJSON(join(cache,'passage-reranking/new-data/manifest.json'))};
    const outlines=await readJSON(join(cache,'scope-weights/source-headings.json')),out=[];
    for(const [key,spec] of Object.entries(registry)) {
        if(spec.fold!==fold)continue;
        const dir=fold==='replication'?'passage-reranking/new-data':fold==='holdout'?'paragraph-ranking/holdout-data':
            fold==='fresh'?'context-mixtures/audited-data':'context-mixtures/data';
        for(const [i,source] of (await readJSON(join(cache,dir,key+'.json'))).docs.entries()) {
            assert.ok(['text','markdown','html'].includes(source.format));
            out.push({key,i,source,spec,headings:outlines[key]?.[i]?.headings??[]});
        }
    }
    assert.ok(out.length);
    return out;
}

// No provider client or write path: a missing embedding cannot make an API call.
export async function readOnlyBank(fold,tokenizer) {
    assert.equal(endianness(),'LE','Frozen float matrices require little endian');
    const name=fold==='replication'?'passage-reranking/new-vectors':'html-parser/format-comparison/heading-embedding-cache';
    const directory=join(cache,name),disk=new Map(),suffix='.text-embedding-3-small-1536.inputs';
    for(const file of await readdir(directory)) {
        if(!file.endsWith('.f32'+suffix))continue;
        const inputs=await readJSON(join(directory,file));
        assert.equal(hash(JSON.stringify([model,dimension,inputs]))+'.f32'+suffix,file);
        inputs.forEach((text,row)=>disk.set(text,{file:file.slice(0,-suffix.length),row,count:inputs.length}));
    }
    async function batch(file,count) {
        const data=await readFile(join(directory,file)),bytes=data.subarray(64);
        assert.equal(bytes.length,count*rowBytes);
        assert.equal(hash(bytes),data.toString('ascii',0,64));
        return bytes;
    }
    async function get(text) {
        const ids=tokenizer.tokenIds(text);
        if(ids.length>8191) {
            const parts=[];
            for(let i=0;i<ids.length;i+=8191)parts.push(Array.from(ids.subarray(i,i+8191)));
            // Historical length-safe requests use deterministic balanced batches.
            const all=[];
            for(let start=0;start<parts.length;) {
                const size=Math.ceil((parts.length-start)/Math.ceil((parts.length-start)/256));
                let end=start,tokens=0;
                while(end<start+size && tokens+parts[end].length<=300000)tokens+=parts[end++].length;
                const input=parts.slice(start,end);
                const bytes=await batch(hash(JSON.stringify([model,dimension,input]))+'.f32',input.length);
                input.forEach((_,j)=>all.push(vectorRow(bytes,j)));
                start=end;
            }
            const sum=new Float64Array(dimension);
            parts.forEach((p,i)=>{for(let j=0;j<dimension;j++)sum[j]+=p.length*all[i][j];});
            const norm=Math.hypot(...sum); assert.ok(Number.isFinite(norm)&&norm>0);
            return Float32Array.from(sum,x=>x/norm);
        }
        const hit=disk.get(text);
        if(!hit) {const e=new Error('Missing read-only embedding: '+hash(text));e.code='MISSING_EMBEDDING';e.input=text;throw e;}
        return vectorRow(await batch(hit.file,hit.count),hit.row).slice();
    }
    return {get,name,inputs:disk.size};
}

export async function buildSource(ctx,item,bank,tokenizer) {
    const {key,i,source}=item, known=new Map(),used=new Map(),remaining=[...archives];
    async function embedBatch(texts) {
        const hashes=texts.map(hash);
        while(remaining.length && hashes.some(h=>!known.has(h))) {
            const directory=remaining.shift();
            let saved;
            try{saved=await snapshot(join(cache,directory,key,String(i)));}
            catch(e){if(e.code==='ENOENT')continue;throw e;}
            assert.equal(saved.ix.id,source.id);
            for(const [j,h] of (saved.ix.hashes??[]).entries())if(!known.has(h))known.set(h,vectorRow(saved.bytes,j));
        }
        for(const [j,h] of hashes.entries())if(!known.has(h))known.set(h,await bank.get(texts[j]));
        return hashes.map(h=>{
            const v=known.get(h);
            used.set(h,hash(Buffer.from(v.buffer,v.byteOffset,v.byteLength)));
            return v;
        });
    }
    const {parseTextTree}=await import(pathToFileURL(join(ctx.runtime,'src/sentences.js')));
    const setup=source.format==='html'?{
        options:{format:'html',sourceId:source.id},
        mapping:alignWhitespace((await parseTextTree(source.raw,{inputFormat:'html'},true)).view,source.source).citations
    }:await sourceOptions(source,item.headings,tokenizer.countTokens);
    const doc=await ctx.api.chunk(source.raw,{...setup.options,...ctx.protocol.baseline,
        countTokens:tokenizer.countTokens,index:true,returnEmbedding:false,embedBatch});
    const frozen=await snapshot(join(cache,'passage-reranking/corpus',key,String(i)));
    assert.equal(frozen.ix.id,source.id);
    const questions=frozen.ix.qs.map(({v,...q})=>({...q,vector:vectorRow(frozen.bytes,v).slice()}));
    const geometry={source:source.id,domain:item.spec.domain,format:source.format,
        rawHash:hash(source.raw),sourceHash:hash(source.source),
        cores:doc.chunks.map(c=>({layout:c.layout,raw:sourceSpans(c),tokens:tokenizer.countTokens(c.text),textHash:hash(c.text)})),
        vectorDigests:[...used]};
    // The portable index already owns its vectors. Do not retain every historical
    // archive matrix through the provider closure during multi-arm evaluation.
    known.clear();
    return {...item,doc,canonical:canonicalMapper(setup.mapping),geometry,questions};
}

export async function prepare(ctx,fold) {
    const tokenizer=openTokenizer(),bank=await readOnlyBank(fold,tokenizer),items=[];
    try{
        for(const item of await sourceItems(fold)) {
            try{items.push(await buildSource(ctx,item,bank,tokenizer));}
            catch(e) {
                if(e.code==='MISSING_EMBEDDING'||e.code==='ENOENT') {
                    await freezeJSON(join(ctx.directory,'missing-'+fold+'.json'),{source:item.source.id,error:e.message,input:e.input});
                }
                throw e;
            }
            if(items.length%10===0)console.log(fold,items.length,'sources built');
        }
        await freezeJSON(join(ctx.directory,'data-'+fold+'.json'),{
            precedence:[...archives,bank.name],newEmbeddingTokens:0,
            sources:items.map(({geometry,questions})=>({...geometry,queryDigest:hash(JSON.stringify(questions))}))
        });
        return {items,tokenizer,bank};
    }catch(e){tokenizer.close();throw e;}
}
