import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync, gunzipSync} from 'node:zlib';

export const here = fileURLToPath(new URL('./', import.meta.url));
export const root = join(here, '.cache/attention-context');
export const hash = value => createHash('sha256').update(value).digest('hex');
export const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));
export const readGzip = async path => JSON.parse(gunzipSync(await readFile(path)));
export async function writeJSON(path, value) {
    await writeFile(path, JSON.stringify(value, null, 2)+'\n');
}
export async function writeGzip(path, value) {
    await writeFile(path, gzipSync(JSON.stringify(value)));
}
export async function freezeJSON(path, value) {
    try { assert.deepEqual(await readJSON(path), value, 'Frozen artifact changed: '+path); }
    catch (e) { if (e.code !== 'ENOENT') throw e; await writeJSON(path, value); }
}

export async function context() {
    const protocol = await readJSON(join(here, 'attention-context-protocol.json'));
    const repository = fileURLToPath(new URL('../', import.meta.url));
    const files = ['config.js', ...(await readdir(join(repository,'src'))).filter(f=>f.endsWith('.js')).sort().map(f=>'src/'+f)];
    const contents = await Promise.all(files.map(async f=>[f,(await readFile(join(repository,f),'utf8')).replaceAll('\r\n','\n')]));
    const runtimeHash = hash(JSON.stringify(contents.map(([f,s])=>[f,hash(s)])));
    const protocolHash = hash(JSON.stringify(protocol));
    const runtimeLockHash = hash(await readFile(join(here,'attention-context-runtime/package-lock.json')));
    const rootLockHash=hash(await readFile(join(repository,'package-lock.json')));
    const benchmarkFiles=[...(await readdir(here)).filter(f=>/^attention-context-.*\.mjs$/.test(f)&&!f.endsWith('-checks.mjs')),
        'attention-context-runtime/model.mjs','attention-context-fixtures.json','bounded-source.mjs','encoder.mjs','corpora.mjs'].sort();
    const benchmarkDigests=await Promise.all(benchmarkFiles.map(async f=>[f,hash((await readFile(join(here,f),'utf8')).replaceAll('\r\n','\n'))]));
    const benchmarkHash=hash(JSON.stringify(benchmarkDigests));
    const fingerprint = hash(JSON.stringify({protocolHash,runtimeHash,runtimeLockHash,rootLockHash,benchmarkHash})).slice(0,20);
    const directory = join(root,fingerprint), runtime = join(directory,'runtime');
    await mkdir(join(runtime,'src'), {recursive:true});
    // Export existing private helpers only in the frozen benchmark copy. Production stays untouched.
    const exports = '\nexport { compileIndex, searchIndexes, unit };\n';
    for (const [f,s] of contents) {
        const text = s+(f==='src/document-index.js' ? exports : '');
        try { assert.equal(await readFile(join(runtime,f),'utf8'),text,'Frozen runtime modified'); }
        catch(e) { if(e.code!=='ENOENT') throw e; await writeFile(join(runtime,f),text,{flag:'wx'}); }
    }
    const stamp = {protocolHash,runtimeHash,runtimeLockHash,rootLockHash,benchmarkHash,node:process.versions.node,platform:process.platform,arch:process.arch};
    await freezeJSON(join(directory,'manifest.json'),{protocol,stamp,benchmarkDigests});
    const api = await import(pathToFileURL(join(runtime,'src/index.js')));
    const index = await import(pathToFileURL(join(runtime,'src/document-index.js')));
    const doc = await import(pathToFileURL(join(runtime,'src/document.js')));
    return {protocol,stamp,directory,runtime,api,index,doc,fingerprint};
}

export function peakRssBytes() {
    // Platforms without an OS high-water counter still retain sampled RSS.
    return Math.max(process.memoryUsage().rss,process.resourceUsage().maxRSS*1024);
}
export function withinLimits(started, protocol) {
    assert.ok(peakRssBytes() <= protocol.selector.maxRssBytes, 'Selector RSS budget exceeded');
    assert.ok((performance.now()-started)/1000 <= protocol.selector.maxSeconds, 'Selector wall-time budget exceeded');
}
