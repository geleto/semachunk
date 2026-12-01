// Reconstruct the measured runtimes without changing the active source checkout.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sha256} from './corpora.mjs';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../',import.meta.url));
const cache = resolve(repo,'benchmarks/.cache');
const root = resolve(repo,process.argv[2] ?? 'benchmarks/.cache/headed-scopes');
assert.ok(root.startsWith(cache+sep), 'Runtime output must be inside benchmarks/.cache');
assert.ok(process.argv.length <= 3);
const expected = JSON.parse(await readFile(new URL('./headed-scopes-runtimes.json',import.meta.url)));
const git = async args => (await exec('git',args,{cwd:repo,encoding:'utf8',maxBuffer:4*1024*1024})).stdout;
const commit = expected.before.baselineCommit;
const files = (await git(['ls-tree','-r','--name-only',commit,'--','src','config.js'])).trim().split(/\r?\n/u);
assert.ok(files.includes('src/index.js') && files.includes('config.js'));
const baseline = await Promise.all(files.map(async f=>[f,await git(['show',commit+':'+f])]));
await mkdir(root,{recursive:true});

async function fingerprint(dir) {
    const names = ['config.js',...(await readdir(resolve(dir,'src'))).filter(f=>f.endsWith('.js')).sort().map(f=>'src/'+f)];
    return sha256(JSON.stringify(await Promise.all(names.map(async f=>
        [f,sha256((await readFile(resolve(dir,f),'utf8')).replaceAll('\r\n','\n'))]))));
}

for (const [arm,metadata] of Object.entries(expected)) {
    const dir = resolve(root,arm);
    let exists = false;
    try {
        assert.deepEqual(JSON.parse(await readFile(resolve(dir,'runtime.json'))),metadata);
        exists = true;
    } catch (e) {if (e.code !== 'ENOENT') throw e;}
    if (!exists) {
        // Refuse to overwrite even a partially prepared directory.
        await mkdir(dir);
        for (const [file,content] of baseline) {
            await mkdir(dirname(resolve(dir,file)),{recursive:true});
            await writeFile(resolve(dir,file),content,{flag:'wx'});
        }
        const patches = arm === 'before' ? [] : ['2026-11-30-html-scope-ownership.patch'];
        if (arm === 'scoped') patches.push('2026-11-30-headed-merge-scopes.patch');
        for (const patch of patches) {
            const args = ['-c','core.autocrlf=false','apply','--directory='+relative(repo,dir).split(sep).join('/'),
                'benchmarks/baselines/'+patch];
            await git([...args.slice(0,4),'--check',...args.slice(4)]);
            await git(args);
        }
        assert.equal(await fingerprint(dir),metadata.implementationHash,arm+' reconstruction differs');
        await writeFile(resolve(dir,'runtime.json'),JSON.stringify(metadata,null,2)+'\n',{flag:'wx'});
    }
    assert.equal(await fingerprint(dir),metadata.implementationHash,arm+' runtime changed');
    console.log(arm,metadata.implementationHash,exists ? 'verified' : 'reconstructed');
}
