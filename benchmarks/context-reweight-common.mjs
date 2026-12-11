import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {context as priorContext,here,hash,readJSON,freezeJSON} from './attention-context-common.mjs';

export {here,hash,readJSON,readGzip,writeJSON,writeGzip,freezeJSON} from './attention-context-common.mjs';
export async function context() {
    const prior=await priorContext(),protocol=await readJSON(join(here,'context-reweight-protocol.json'));
    assert.equal(prior.fingerprint,protocol.prior,'Prior scores/runtime changed');
    assert.deepEqual(protocol.baseline,prior.protocol.baseline);
    const files=(await readdir(here)).filter(f=>/^context-reweight-.*\.mjs$/.test(f)&&!f.endsWith('-checks.mjs')).sort();
    const digests=await Promise.all(files.map(async f=>[f,hash((await readFile(join(here,f),'utf8')).replaceAll('\r\n','\n'))]));
    const stamp={prior:prior.stamp,protocolHash:hash(JSON.stringify(protocol)),codeHash:hash(JSON.stringify(digests))};
    const fingerprint=hash(JSON.stringify(stamp)).slice(0,20),directory=join(here,'.cache/context-reweight',fingerprint);
    await mkdir(directory,{recursive:true});
    await freezeJSON(join(directory,'manifest.json'),{protocol,stamp,digests});
    return {...prior,protocol,stamp,fingerprint,directory,priorDirectory:prior.directory};
}
export function armName(method,selector,alpha,policy='redistribute') {
    if(alpha===1)return 'core';
    if(method==='vector'&&selector==='all'&&alpha===.7)return 'keep';
    return [method,selector,'a'+Math.round(alpha*100),...(policy==='remove'?['remove']:[])].join('-');
}
export function recipes(protocol) {
    const arms={core:{method:'vector',selector:'all',alpha:1,policy:'redistribute'}};
    const selectors=['all',...['attention','cosine'].flatMap(f=>protocol.dropTargets.map(t=>f+'-d'+Math.round(t*100)))];
    for(const method of ['vector','joint','reader'])for(const selector of method==='reader'?['all']:selectors)
        for(const alpha of protocol.alphas.filter(a=>a!==1)) {
            const policies=method==='vector'&&selector!=='all'&&alpha!==0?['redistribute','remove']:['redistribute'];
            for(const policy of policies)arms[armName(method,selector,alpha,policy)]={method,selector,alpha,policy};
        }
    return arms;
}
