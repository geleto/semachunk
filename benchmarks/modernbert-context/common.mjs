import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';

export const here=fileURLToPath(new URL('./',import.meta.url));
export const cache=join(here,'../.cache');
export const settings=JSON.parse(await readFile(join(here,'protocol.json'),'utf8'));
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const studyId=digest(JSON.stringify(settings)).slice(0,16);
export const directory=join(cache,'modernbert-context',studyId);
export const fileFor=(fold,kind,i,ext='json.gz')=>join(directory,fold,kind,String(i).padStart(3,'0')+'.'+ext);
export const readZip=async file=>JSON.parse(gunzipSync(await readFile(file)));
export async function atomic(file,data) {
    await mkdir(dirname(file),{recursive:true});
    const temp=file+'.'+process.pid+'.tmp';
    await writeFile(temp,data);
    await rename(temp,file);
}
export const writeZip=(file,data)=>atomic(file,gzipSync(JSON.stringify(data),{level:3}));
export async function freeze(file,data) {
    try {assert.deepEqual(JSON.parse(await readFile(file,'utf8')),data);}
    catch(e) {if(e.code!=='ENOENT')throw e;await atomic(file,JSON.stringify(data,null,2)+'\n');}
}
