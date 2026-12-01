// Reconstruct the measured merge-only runtime without changing the checkout.
import './headed-scopes-freeze.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cp, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {sha256} from './corpora.mjs';

const metadata = JSON.parse(await readFile(new URL('./semantic-merge-only-runtime.json',import.meta.url)));
const baseline = new URL('./.cache/headed-scopes/scoped/',import.meta.url);
const runtime = new URL('./.cache/semantic-merge-only/runtime/',import.meta.url);
const old = JSON.parse(await readFile(new URL('runtime.json',baseline)));
assert.equal(old.implementationHash,metadata.baselineHash);
let exists = false;
try {
    assert.deepEqual(JSON.parse(await readFile(new URL('runtime.json',runtime))),metadata);
    exists = true;
} catch (e) {if (e.code !== 'ENOENT') throw e;}
if (!exists) {
    await mkdir(new URL('./.cache/semantic-merge-only/',import.meta.url),{recursive:true});
    await mkdir(runtime); // Refuse to overwrite an incomplete runtime.
    await cp(new URL('src/',baseline),new URL('src/',runtime),{recursive:true});
    await cp(new URL('config.js',baseline),new URL('config.js',runtime));
    const copied = ['config.js',...(await readdir(new URL('src/',runtime))).filter(f=>f.endsWith('.js')).map(f=>'src/'+f)];
    for (const f of copied) await writeFile(new URL(f,runtime),(await readFile(new URL(f,runtime),'utf8')).replaceAll('\r\n','\n'));
    const args = ['-c','core.autocrlf=false','apply','--directory=benchmarks/.cache/semantic-merge-only/runtime',
        'benchmarks/baselines/'+metadata.patch];
    const git = promisify(execFile);
    const cwd = fileURLToPath(new URL('../',import.meta.url));
    await git('git',[...args.slice(0,4),'--check',...args.slice(4)],{cwd});
    await git('git',args,{cwd});
}
const files = ['config.js',...(await readdir(new URL('src/',runtime))).filter(f=>f.endsWith('.js')).sort().map(f=>'src/'+f)];
const hash = sha256(JSON.stringify(await Promise.all(files.map(async f=>
    [f,sha256((await readFile(new URL(f,runtime),'utf8')).replaceAll('\r\n','\n'))]))));
assert.equal(hash,metadata.implementationHash,'Merge-only runtime changed');
if (!exists) await writeFile(new URL('runtime.json',runtime),JSON.stringify(metadata,null,2)+'\n',{flag:'wx'});
console.log('merge-only',hash,exists ? 'verified' : 'reconstructed');
