import assert from 'node:assert/strict';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {context as prior,here,hash,readJSON,freezeJSON} from './preview-prune-common.mjs';
export {here,hash,readJSON,readGzip,writeJSON,writeGzip,freezeJSON} from './preview-prune-common.mjs';
export async function context() {
    const parent=await prior(),spec=await readJSON(join(here,'attention-refine-protocol.json'));
    assert.equal(parent.fingerprint,spec.parent);
    const protocol={...spec,baseline:parent.protocol.baseline,selector:parent.protocol.selector};
    const files=(await readdir(here)).filter(f=>/^attention-refine-.*\.(mjs|py|txt)$/.test(f)&&!/(report|checks)\./.test(f)).sort();
    const digests=await Promise.all(files.map(async f=>[f,hash((await readFile(join(here,f),'utf8')).replaceAll('\r\n','\n'))]));
    const model=await readJSON(join(here,'.cache/attention-refine/model/manifest.json'));
    const stamp={parent:parent.stamp,protocolHash:hash(JSON.stringify(protocol)),codeHash:hash(JSON.stringify(digests)),modelHash:hash(JSON.stringify(model))};
    const fingerprint=hash(JSON.stringify(stamp)).slice(0,20),directory=join(here,'.cache/attention-refine',fingerprint);
    await mkdir(directory,{recursive:true});await freezeJSON(join(directory,'manifest.json'),{protocol,stamp,digests,model});
    return {...parent,protocol,stamp,directory,fingerprint,priorDirectory:parent.directory};
}
