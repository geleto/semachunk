import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {context as parentContext,here,hash,readJSON,freezeJSON} from './context-reweight-common.mjs';
export {here,hash,readJSON,readGzip,writeJSON,writeGzip,freezeJSON} from './attention-context-common.mjs';

export async function context() {
    const parent=await parentContext(),protocol=await readJSON(join(here,'window-baseline-protocol.json'));
    assert.equal(parent.fingerprint,protocol.parent);assert.deepEqual(parent.protocol.baseline,protocol.baseline);
    const files=(await readdir(here)).filter(f=>/^window-baseline-.*\.mjs$/.test(f)&&!f.endsWith('-checks.mjs')).sort();
    const digests=await Promise.all(files.map(async f=>[f,hash((await readFile(join(here,f),'utf8')).replaceAll('\r\n','\n'))]));
    const stamp={parent:parent.stamp,protocolHash:hash(JSON.stringify(protocol)),codeHash:hash(JSON.stringify(digests))};
    const fingerprint=hash(JSON.stringify(stamp)).slice(0,20),directory=join(here,'.cache/window-baseline',fingerprint);
    await mkdir(directory,{recursive:true});
    await freezeJSON(join(directory,'manifest.json'),{protocol,stamp,digests});
    return {...parent,protocol,stamp,fingerprint,directory,parentDirectory:parent.directory};
}
