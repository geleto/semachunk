// Materialize the exact text seen by the reader, with the frozen first-stage vectors.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { chunk, getChunkPassage } from '../src/index.js';
import { alignWhitespace, covers, joinViews, sourceSpans } from '../src/citations.js';
import { chunkPassageParts } from '../src/document.js';
import { parseTextTree } from '../src/sentences.js';
import { canonicalMapper, sourceOptions } from './bounded-source.mjs';
import { cache, sha256 } from './corpora.mjs';
import { dimension, model, openReplay } from './encoder.mjs';
import { semachunkLayout } from './html-retrieval-layout.mjs';

const root = join(cache,'passage-reranking','corpus');
const replication = join(cache,'passage-reranking','new-data');
const rankings = join(cache,'paragraph-ranking'), mixtures = join(cache,'context-mixtures');
const read = async path => JSON.parse(await readFile(path));
const zipped = async path => JSON.parse(gunzipSync(await readFile(path)));
const registry = {...await read(join(mixtures,'data/manifest.json')), ...await read(join(rankings,'holdout-data/manifest.json'))};
if (process.argv[2]==='replication') Object.assign(registry,await read(join(replication,'manifest.json')));
const headings = await read(join(cache,'scope-weights/source-headings.json'));
const row = (bytes,i) => new Float32Array(bytes.buffer,bytes.byteOffset+i*dimension*4,dimension);

async function snapshot(stem) {
    const ix = await zipped(stem+'.json.gz'), bytes = await readFile(stem+'.f32');
    assert.equal(sha256(bytes),ix.vectorHash ?? ix.vectorSHA256 ?? ix.hash);
    return {ix,bytes};
}

function seed({ix,bytes}, map) {
    ix.hashes.forEach((h,i)=>map.set(h,row(bytes,i)));
}

async function replay(inputs, known, bank) {
    const hashes = inputs.map(sha256);
    const missing = new Map();
    hashes.forEach((h,i)=>{if (!known.has(h)) missing.set(h,inputs[i]);});
    if (missing.size) {
        const fresh = await bank.embed([...missing.values()]);
        [...missing.keys()].forEach((h,i)=>known.set(h,fresh[i]));
    }
    return hashes.map(h=>known.get(h));
}

function adjacentPairs(doc, blocks, views, add) {
    const spans = doc.nodes.map(sourceSpans);
    const available = doc.chunks.map((_,i)=>chunkPassageParts(doc,i,1,()=>true));
    const viewed = new Set(blocks.map(c=>JSON.stringify([views[c.win].raw,views[c.win].tokens])));
    const heads = blocks.map((c,i)=>{
        const range = views[c.bare].raw;
        const ps = doc.chunks[i].nodeIds.filter(k=>doc.nodes[k].type==='paragraph' && doc.nodes[k].text &&
            spans[k].length && !covers(spans[k],range));
        assert.equal(ps.length,c.pa.length);
        return ps.map((k,j)=>({start:spans[k][0][0],key:c.pa[j]})).sort((a,b)=>a.start-b.start);
    });
    const joins = [];
    for (let i=0;i+1<blocks.length;i++) {
        const left = available[i+1][0], right = available[i][2];
        if (!left?.text || !right?.text || !covers(sourceSpans(left),views[blocks[i].bare].raw) ||
            !covers(sourceSpans(right),views[blocks[i+1].bare].raw)) continue;
        const pair = joinViews([left,right],'\n\n'), win = add(pair,true);
        if (win===undefined) continue;
        const key = JSON.stringify([views[win].raw,views[win].tokens]);
        if (viewed.has(key)) continue;
        viewed.add(key);
        joins.push({left:i,win,edge:[heads[i].at(-1)?.key ?? blocks[i].v,heads[i+1][0]?.key ?? blocks[i+1].v]});
    }
    return joins;
}

async function build(source,key,i,fold,bank,splitBank) {
    const stem = dir=>join(dir,key,String(i));
    const fresh = fold==='replication';
    const old = fresh ? undefined : await snapshot(stem(rankings));
    const structural = fresh ? undefined : await snapshot(stem(join(cache,'blocks-retrieval')));
    const known = new Map();
    if (old) {
        assert.equal(old.ix.id,source.id);
        assert.equal(structural.ix.id,source.id);
        seed(old,known);
        seed(structural,known);
    }
    const html = source.format==='html';
    const history = fresh ? undefined : await zipped(stem(join(cache,html?'html-parser/current':'neighbor-threshold'))+'.json.gz');
    const edges = fresh ? known : history.originalEdges ? new Map() : new Map(known);
    if (history?.originalEdges) {
        for (const dir of ['hierarchy-probes/indexes','bounded-passages','structural-limits']) {
            seed(await snapshot(stem(join(cache,dir))),edges);
        }
    } else if (!fresh && !html && fold!=='development') {
        seed(await snapshot(stem(rankings)+'.detail'),edges);
    }
    const {options,mapping} = html ? {
        options:{format:'html',sourceId:source.id,sizeUnit:'tokens',countTokens:bank.countTokens,returnEmbedding:false},
        mapping:alignWhitespace((await parseTextTree(source.raw,{inputFormat:'html'},true)).view,source.source).citations
    } : await sourceOptions(source,headings[key]?.[i]?.headings ?? [],bank.countTokens);
    const doc = await chunk(source.raw,{...options,strategy:'semantic',maxChunkSize:512,maxStructuralMergeSize:256,maxPassageSize:512,
        similarityThreshold:.15,joinParagraphs:true,embedBatch:inputs=>replay(inputs,edges,splitBank)});
    const canonical = canonicalMapper(mapping), texts = new Map(), views = [], seen = new Map();
    function keyFor(text,node) {
        const h = node?.headingPath?.at(-1)?.trim(), input = h ? h+'\n\n'+text : text;
        if (!texts.has(input)) texts.set(input,texts.size);
        return texts.get(input);
    }
    function add(view, optional=false) {
        const tokens = bank.countTokens(view.text);
        if (optional && tokens>512) return;
        const raw = sourceSpans(view), id = JSON.stringify([raw,view.text]);
        assert.ok(tokens>0 && tokens<=512 && raw.length);
        if (!seen.has(id)) {
            const ranges=canonical(raw);
            assert.ok(ranges.length && ranges.every(([a,b])=>0<=a && a<b && b<=source.source.length));
            seen.set(id,views.length);
            views.push({raw,ranges,tokens,text:view.text});
        }
        return seen.get(id);
    }
    const layouts = {}, parts = {};
    for (const name of ['blocks','semantic']) {
        parts[name] = {...doc,chunks:doc.chunks.filter(c=>c.layout===name)};
        layouts[name] = semachunkLayout(parts[name],parts.blocks,keyFor,add,bank.countTokens,name==='semantic');
    }
    const inputs = [...texts.keys()];
    if (!fresh && fold!=='development') {
        const ref = await snapshot(stem(join(cache,'mastra-finalists')));
        for (const name of ['blocks','semantic']) {
            assert.equal(layouts[name].length,ref.ix.layouts[name].length);
            layouts[name].forEach((c,j)=>{
                const p = ref.ix.layouts[name][j];
                assert.deepEqual(views[c.bare].raw,ref.ix.views[p.bare].raw);
                assert.deepEqual(views[c.win].raw,ref.ix.views[p.win].raw);
                assert.equal(c.pa.length,p.pa.length);
                assert.equal(c.section<0,p.section<0);
                known.set(sha256(inputs[c.v]),row(ref.bytes,p.v));
                c.pa.forEach((v,k)=>known.set(sha256(inputs[v]),row(ref.bytes,p.pa[k])));
                if (c.section>=0) known.set(sha256(inputs[c.section]),row(ref.bytes,p.section));
            });
        }
    }
    let pos=0;
    for (const name of ['blocks','semantic']) {
        for (const [j,c] of layouts[name].entries()) {
            const win = add(getChunkPassage(doc,pos++,{countTokens:bank.countTokens}));
            if (name==='blocks' && structural) {
                const a=structural.ix.layouts.blocks[j], v=structural.ix.views;
                const expected=covers(v[a.wide].raw,v[a.win].raw)?v[a.wide]:v[a.win];
                assert.deepEqual(views[win].raw,expected.raw);
                assert.equal(views[win].tokens,expected.tokens);
            } else if (name==='semantic') {
                assert.deepEqual(views[win].raw,views[c.win].raw);
                assert.equal(views[win].tokens,views[c.win].tokens);
            }
            c.win=win;
        }
    }
    const joins = adjacentPairs(parts.blocks,layouts.blocks,views,add);
    const vectors = await replay(inputs,known,bank);
    const questions = fresh ? source.questions : old.ix.qs;
    const queryVectors = fresh ? await replay(questions.map(q=>q.text),known,bank) : questions.map(q=>row(old.bytes,q.v));
    const qs = questions.map((q,j)=>({...q,v:vectors.push(queryVectors[j])-1}));
    const bytes = Buffer.concat(vectors.map(v=>Buffer.from(v.buffer,v.byteOffset,v.byteLength)));
    const ix = {id:source.id,format:source.format,model,dimension,views,layouts,joins,qs,vectorHash:sha256(bytes)};
    await writeFile(stem(root)+'.f32',bytes);
    await writeFile(stem(root)+'.json.gz',gzipSync(JSON.stringify(ix)));
}

const replayCache=process.argv[2]==='replication' ? join(cache,'passage-reranking','new-vectors') :
    join(cache,'html-parser/format-comparison/heading-embedding-cache');
const bank=await openReplay(undefined,replayCache,{lengthSafe:true,concurrency:3});
try {
    for (const fold of process.argv[2] ? [process.argv[2]] : ['development','confirmation','fresh','holdout']) {
        for (const [key,spec] of Object.entries(registry)) {
            if (spec.fold!==fold) continue;
            const dir=fold==='replication'?replication:fold==='holdout'?join(rankings,'holdout-data'):join(mixtures,fold==='fresh'?'audited-data':'data');
            const {docs} = await read(join(dir,key+'.json'));
            const split = docs.some(d=>d.format==='html') ? await openReplay(undefined,join(cache,'html-markdown/vectors',key),{lengthSafe:true}) : bank;
            await mkdir(join(root,key),{recursive:true});
            try {for (const [i,doc] of docs.entries()) await build(doc,key,i,fold,bank,split);}
            finally {if (split!==bank) split.close();}
        }
        console.log(fold,'ready;',bank.stats.apiInputTokens,'new ranking tokens');
    }
} finally {bank.close();}
