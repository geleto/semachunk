import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {context as parentContext, here, hash, readJSON, freezeJSON} from './attention-refine-common.mjs';
export {here, hash, readJSON, readGzip, writeJSON, writeGzip, freezeJSON} from './attention-refine-common.mjs';

export const scriptHash = async name => hash((await readFile(join(here, name), 'utf8')).replaceAll('\r\n','\n'));
export async function study() {
    const parent = await parentContext();
    const spec = await readJSON(join(here, 'sentence-deletion-protocol.json'));
    assert.equal(parent.fingerprint, spec.parent);
    const stamp = {parent: parent.stamp, protocolHash: hash(JSON.stringify(spec))};
    const fingerprint = hash(JSON.stringify(stamp)).slice(0,20);
    const directory = join(here, '.cache/sentence-deletion', fingerprint);
    await mkdir(directory, {recursive:true});
    await freezeJSON(join(directory, 'manifest.json'), {stamp, spec, fingerprint});
    return {...parent, parent, stamp, directory, fingerprint, spec, protocol: {...parent.protocol, ...spec}};
}
