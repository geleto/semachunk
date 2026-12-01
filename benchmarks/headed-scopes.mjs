// Compare frozen scope runtimes or chunk targets through the public API.
import assert from 'node:assert/strict';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync, gunzipSync} from 'node:zlib';
import {alignWhitespace, sourceSpans} from '../src/citations.js';
import {canonicalMapper, sourceOptions} from './bounded-source.mjs';
import {cache, sha256} from './corpora.mjs';
import {dimension, model, openReplay} from './encoder.mjs';

const read = async path => JSON.parse(await readFile(path));
const zipped = async path => JSON.parse(gunzipSync(await readFile(path)));
const args = process.argv.slice(2);
const study = args.find(a => a.startsWith('--study='))?.split('=')[1] ?? 'scopes';
const studyNames = {scopes:'headed-scopes','chunk-sizes':'headed-chunk-sizes',thresholds:'headed-thresholds','merge-only':'semantic-merge-only'};
assert.ok(Object.hasOwn(studyNames,study), 'Unknown study');
const studyName = studyNames[study];
const arm = args.find(a => a.startsWith('--arm='))?.split('=')[1] ?? (study === 'scopes' ? 'before' : study === 'merge-only' ? 'mergeonly' : 'scoped');
const protocol = await read(new URL('./'+studyName+'-protocol.json', import.meta.url));
assert.ok(Object.hasOwn(protocol.arms, arm), 'Unknown arm');
assert.equal(model, protocol.model);
assert.equal(dimension, protocol.dimensions);
const runtime = new URL(study === 'merge-only' ? './.cache/semantic-merge-only/runtime/' : './.cache/headed-scopes/'+arm+'/', import.meta.url);
const {chunk, getChunkPassage, search} = await import(new URL('src/index.js',runtime));
const {parseTextTree} = await import(new URL('src/sentences.js',runtime));
const codeFiles = ['config.js', ...(await readdir(new URL('src/',runtime))).filter(f=>f.endsWith('.js')).sort().map(f=>'src/'+f)];
const implementationHash = sha256(JSON.stringify(await Promise.all(codeFiles.map(async f=>
    [f,sha256((await readFile(new URL(f,runtime),'utf8')).replaceAll('\r\n','\n'))]))));
assert.equal(implementationHash,(await read(new URL('runtime.json',runtime))).implementationHash,'Frozen runtime changed');
if (protocol.implementationHash) assert.equal(implementationHash,protocol.implementationHash,'Study runtime changed');
const root = join(cache, studyName);
const ranking = join(cache, 'paragraph-ranking'), mixtures = join(cache, 'context-mixtures');
const replication = join(cache, 'passage-reranking/new-data');
const registry = {...await read(join(mixtures, 'data/manifest.json')),
    ...await read(join(ranking, 'holdout-data/manifest.json')), ...await read(join(replication, 'manifest.json'))};
const outlines = await read(join(cache, 'scope-weights/source-headings.json'));
const folds = args.filter(a => protocol.folds.includes(a));
assert.ok(args.every(a => protocol.folds.includes(a) || /^--(new-tokens=\d+|config=[\w-]+|chunk-size=\d+|study=(scopes|chunk-sizes|thresholds|merge-only)|arm=(before|ownership|scoped|mergeonly)|strategy=(blocks|semantic)|selected|verify-references|smoke)$/.test(a)), 'Unknown argument');
const cap = Number(args.find(a => a.startsWith('--new-tokens='))?.split('=')[1] ?? 0);
const selected = args.find(a => a.startsWith('--config='))?.split('=')[1];
const strategy = args.find(a => a.startsWith('--strategy='))?.split('=')[1];
const chunkSize = args.find(a => a.startsWith('--chunk-size='))?.split('=')[1];
const selection = args.includes('--selected') && await read(join(root,'selection.json'));
if (selection) {
    assert.equal(selection.protocolHash,sha256(JSON.stringify(protocol)),'Selection protocol changed');
    assert.equal(selection.implementationHash,implementationHash,'Selection runtime changed');
}
const verifyReferences = args.includes('--verify-references');
assert.ok(!verifyReferences || study === 'thresholds', 'Reference replay is only supported for the threshold study');
const configs = [...protocol.configurations,...(selection?.extraConfigurations ?? [])].filter(c => (!c.reuse || verifyReferences) && c.arm===arm && (!selected || c.name === selected) &&
    (!strategy || c.strategy === strategy) && (!chunkSize || c.maxChunkSize === Number(chunkSize)) &&
    (!selection || selection.validationConfigurations.includes(c.name)));
assert.ok(configs.length, 'No runnable configuration; reused references are read directly by the grader');
const smoke = args.includes('--smoke');
const protocolHash = sha256(JSON.stringify(protocol));
const stamp = {implementationHash, protocolHash, model, dimension, smoke};
const banks = new Map(), observedVectors = new Map();
let tokensLeft = cap;
const executionStarted = new Date().toISOString();
let completed = false;

async function bankFor(fold) {
    const name = fold === 'replication' ? 'passage-reranking/new-vectors' : 'html-parser/format-comparison/heading-embedding-cache';
    if (!banks.has(name)) banks.set(name, await openReplay(undefined, join(cache, name), {
        lengthSafe:true, concurrency:1, maxNewTokens:tokensLeft
    }));
    return banks.get(name);
}

async function snapshot(stem) {
    const ix = await zipped(stem+'.json.gz'), bytes = await readFile(stem+'.f32');
    assert.equal(sha256(bytes), ix.vectorHash ?? ix.vectorSHA256 ?? ix.hash, stem);
    assert.equal(ix.model ?? model, model);
    assert.equal(ix.dimension ?? dimension, dimension);
    return {ix, bytes};
}

function row(bytes, i) {
    assert.ok(Number.isInteger(i) && i >= 0 && (i+1)*dimension*4 <= bytes.length);
    return new Float32Array(bytes.buffer, bytes.byteOffset+i*dimension*4, dimension);
}

async function sources(fold) {
    const result = [];
    for (const [key, spec] of Object.entries(registry)) {
        if (spec.fold !== fold) continue;
        const dir = fold === 'replication' ? replication : fold === 'holdout' ? join(ranking, 'holdout-data') :
            join(mixtures, fold === 'fresh' ? 'audited-data' : 'data');
        for (const [i, source] of (await read(join(dir, key+'.json'))).docs.entries()) result.push({key, i, source, spec});
    }
    return smoke ? result.slice(0, 1) : result;
}

async function build(item, config, bank) {
    const {key, i, source} = item;
    const frozen = await snapshot(join(cache, 'passage-reranking/corpus', key, String(i)));
    assert.equal(frozen.ix.id, source.id);
    const known = new Map();
    // Old experiments recorded exact input hashes. Load a source's matrices lazily,
    // using the same precedence for both treatments and every run.
    const archives = ['paragraph-ranking', 'blocks-retrieval', 'blocks-retrieval/384', 'blocks-retrieval/512',
        'hierarchy-probes/indexes', 'bounded-passages', 'structural-limits', 'structural-upper-controls'];
    async function seedNext() {
        while (archives.length) {
            const dir = archives.shift();
            let saved;
            try {saved = await snapshot(join(cache, dir, key, String(i)));}
            catch (e) {if (e.code === 'ENOENT') continue; throw e;}
            assert.equal(saved.ix.id, source.id);
            for (const [j, h] of (saved.ix.hashes ?? []).entries()) if (!known.has(h)) known.set(h, row(saved.bytes, j));
            return;
        }
    }
    const inputs = new Set();
    async function embedBatch(texts) {
        const hashes = texts.map(sha256);
        while (archives.length && hashes.some(h => !known.has(h))) await seedNext();
        const missing = new Map();
        texts.forEach((t, j) => {inputs.add(t); if (!known.has(hashes[j])) missing.set(hashes[j], t);});
        if (missing.size) {
            const before = bank.stats.apiInputTokens;
            const vectors = await bank.embed([...missing.values()]);
            tokensLeft -= bank.stats.apiInputTokens-before;
            assert.ok(tokensLeft >= 0, 'New embedding token budget exhausted');
            [...missing.keys()].forEach((h, j) => known.set(h, vectors[j]));
        }
        return hashes.map(h => {
            const v = known.get(h), digest = sha256(Buffer.from(v.buffer, v.byteOffset, v.byteLength));
            const identity = source.id+'\0'+h;
            if (observedVectors.has(identity)) assert.equal(digest, observedVectors.get(identity), 'Treatment changed a shared vector');
            observedVectors.set(identity, digest);
            return v;
        });
    }
    const setup = source.format === 'html' ? {
        options:{format:'html', sourceId:source.id},
        mapping:alignWhitespace((await parseTextTree(source.raw, {inputFormat:'html'}, true)).view, source.source).citations
    } : await sourceOptions(source, outlines[key]?.[i]?.headings ?? [], bank.countTokens);
    const started = performance.now();
    const doc = await chunk(source.raw, {...setup.options, strategy:config.strategy, sizeUnit:'tokens', countTokens:bank.countTokens,
        maxChunkSize:config.maxChunkSize,
        maxPassageSize:config.maxPassageSize ?? protocol.maxPassageSize,
        similarityThreshold:config.similarityThreshold ?? protocol.fixed.similarityThreshold,
        joinParagraphs:config.strategy === 'semantic', index:true, returnEmbedding:false, embedBatch});
    const canonical = canonicalMapper(setup.mapping);
    const geometry = {
        source:source.id, domain:item.spec.domain, format:source.format, rawHash:sha256(source.raw), sourceHash:sha256(source.source),
        sourceTokens:bank.countTokens(source.source), nativeHeadings:doc.nodes.filter(n=>n.type==='heading').length, explicitArticles:doc.nodes.filter(n=>n.type==='article').length, buildMs:performance.now()-started,
        embeddingInputs:inputs.size, embeddingTokens:[...inputs].reduce((s,t) => s+bank.countTokens(t), 0),
        indexEmbeddings:doc.index.embeddings.length,
        indexEmbeddingTokens:doc.index.embeddings.reduce((s,[t]) => s+bank.countTokens(t), 0),
        cores:doc.chunks.map(c => ({layout:c.layout, raw:sourceSpans(c), tokens:bank.countTokens(c.text), textHash:sha256(c.text)}))
    };
    if (study === 'thresholds' || study === 'merge-only') geometry.vectorDigests = [...inputs].map(t => {
        const h = sha256(t);
        return [h,observedVectors.get(source.id+'\0'+h)];
    });
    for (const [j,c] of doc.chunks.entries()) {
        assert.ok(!c.tokenLimitExceeded && !c.sizeLimitExceeded, source.id+' oversized core');
        if (study !== 'merge-only' || c.layout !== 'semantic') {
            assert.ok(geometry.cores[j].tokens <= config.maxChunkSize, source.id+' chunk budget');
        }
    }
    const questions = frozen.ix.qs.map(({v, ...q}) => ({...q, vector:row(frozen.bytes, v).slice()}));
    return {...item, doc, canonical, geometry, questions};
}

async function evaluate(items, scope, bank) {
    const groups = scope.startsWith('shared-') ? [items] : [];
    if (!groups.length) {
        const collections = new Map();
        for (const item of items) {
            if (item.spec.pool !== 'collection') groups.push([item]);
            else {
                if (!collections.has(item.key)) {const group=[]; collections.set(item.key, group); groups.push(group);}
                collections.get(item.key).push(item);
            }
        }
    }
    const views=[], seen=new Map(), questions=[];
    const bySource = new Map(items.map(d => [d.source.id, d]));
    assert.equal(bySource.size, items.length, 'Duplicate source identities');
    function viewId(source, passage, core) {
        const item = bySource.get(source), tokens=bank.countTokens(passage.text);
        const coreTokens = core && bank.countTokens(core.text);
        assert.ok(tokens > 0 && tokens <= (study === 'merge-only' ? Math.max(item.doc.maxPassageSize,coreTokens) : item.doc.maxPassageSize));
        if (study === 'merge-only' && coreTokens > item.doc.maxPassageSize) assert.equal(passage.text,core.text,'Oversized core gained context');
        const key = JSON.stringify([source, sourceSpans(passage), passage.text]);
        if (!seen.has(key)) {
            const raw=sourceSpans(passage), ranges=item.canonical(raw);
            assert.ok(ranges.length);
            assert.ok(ranges.every(([a,b]) => 0 <= a && a < b && b <= item.source.source.length));
            seen.set(key, views.length);
            views.push({source, raw, ranges, tokens, text:passage.text});
        }
        return seen.get(key);
    }
    // Materialize all candidate passages so geometry and actual reader limits are checked,
    // including passages that never enter the first five results.
    const windows = items.map(item => ({source:item.source.id,
        views:item.doc.chunks.map((core,i) => viewId(item.source.id, getChunkPassage(item.doc, i),core))}));
    for (const group of groups) {
        const docs=group.map(d => d.doc);
        for (const item of group) for (const {vector, ...q} of item.questions) {
            const hits={};
            for (const rerank of [false, true]) {
                const found=await search(docs, vector, {rerank, queryText:q.text});
                assert.ok(found.length > 0 && found.length <= protocol.fixed.limit);
                hits[rerank ? 'default' : 'dense'] = found.map(h => viewId(h.sourceId, h.passage,h.chunk));
            }
            questions.push({...q, source:item.source.id, domain:item.spec.domain, hits});
        }
    }
    return {scope, questions, views, windows};
}

await mkdir(root, {recursive:true});
try {
    // Visit the shared replay bank before replication's separate bank, so the
    // remaining token allowance can be handed to the second bank once.
    for (const fold of protocol.folds.filter(f => !folds.length || folds.includes(f))) {
        const original=await sources(fold), bank=await bankFor(fold);
        assert.ok(original.length, 'Empty fold');
        const directory=join(root, smoke ? 'smoke' : fold);
        await mkdir(directory, {recursive:true});
        for (const config of configs) {
            const file=join(directory, config.name+'.json.gz');
            try {
                const saved=await zipped(file);
                assert.deepEqual(saved.stamp, stamp, 'Stale benchmark checkpoint; use a new cache directory');
                console.log(fold, config.name, 'cached');
                continue;
            } catch (e) {if (e.code !== 'ENOENT') throw e;}
            const started=performance.now(), items=[];
            for (const [i, item] of original.entries()) {
                items.push(await build(item, config, bank));
                if ((i+1)%10 === 0 || i+1 === original.length) console.log(fold, config.name, i+1+'/'+original.length, 'sources built');
            }
            const scopes=[fold];
            if (!['development','confirmation'].includes(fold)) scopes.push('shared-'+fold);
            const runs=[];
            for (const scope of scopes) {
                runs.push(await evaluate(items, scope, bank));
                console.log(scope, config.name, runs.at(-1).questions.length, 'queries x 2 scoring modes');
            }
            const output={stamp, config, geometry:items.map(d => d.geometry), runs, seconds:(performance.now()-started)/1000,
                replayStats:[...banks].map(([directory,b]) => ({directory, ...b.stats}))};
            await writeFile(file, gzipSync(JSON.stringify(output)));
            console.log(fold, config.name, 'saved;', Math.round(output.seconds)+'s;', cap-tokensLeft, 'new embedding tokens');
        }
    }
    completed = true;
} finally {
    // Preserve actual provider usage even when a bounded precomputation stops early.
    const executions = join(root, 'executions');
    await mkdir(executions, {recursive:true});
    await writeFile(join(executions, Date.now()+'-'+process.pid+'.json'), JSON.stringify({
        started:executionStarted, completed, args, stamp, tokenAllowance:cap,
        replayStats:[...banks].map(([directory,b]) => ({directory, ...b.stats}))
    }, null, 2)+'\n');
    for (const b of banks.values()) b.close();
}
