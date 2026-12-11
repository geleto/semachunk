import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {asset,tarJSON} from '../corpora.mjs';
import {papers} from '../markdown-corpora.mjs';
import {sourceItems} from '../attention-context-data.mjs';
import {context} from '../attention-context-common.mjs';
import {openReplay,openTokenizer} from '../encoder.mjs';
import {describe,portable} from './geometry.mjs';
import {directory,cache,here,fileFor,studyId,settings,digest,freeze,writeZip,readZip} from './common.mjs';

const spec=JSON.parse(await readFile(join(here,'external-protocol.json'),'utf8'));
const fold=spec.fold, path=join(directory,fold);
const excluded=new Set();
for(const name of settings.folds)for(const {source} of await sourceItems(name))excluded.add(source.id.toLowerCase());
const older=JSON.parse(await readFile(join(here,'../results/2026-11-26-semantic-settings-data.json'),'utf8'));
for(const set of Object.values(older.sets))for(const id of set.sources)excluded.add(id.toLowerCase());
const dataset=await tarJSON(await asset(spec.asset),'qasper-dev-v0.3.json');
const ids=Object.keys(dataset).filter(id=>!excluded.has(id.toLowerCase()))
    .sort((a,b)=>digest(spec.salt+a).localeCompare(digest(spec.salt+b),'en'));
const items=[];
for(const id of ids) {
    const d=papers([[id,dataset[id]]]);
    if(!d.questions.length)continue;
    const raw=d.docs[0].source;
    const questions=d.questions.map(q=>({id:q.id,text:q.text,references:q.references.map(ref=>
        ref.map(([i,a,b])=>{assert.equal(i,0);return [a,b];}))}));
    items.push({source:{id,raw,source:raw,format:'markdown'},questions,headings:[],key:'external-qasper',
        spec:{domain:'papers',pool:'document'}});
    if(items.length===spec.papers)break;
}
assert.equal(items.length,spec.papers);
const ctx=await context(),tokenizer=openTokenizer();
await freeze(join(path,'manifest.json'),{studyId,runtime:ctx.stamp,fold,sources:items.map(r=>r.source.id),
    protocol:digest(JSON.stringify(spec)),digest:digest(JSON.stringify(items))});
await writeZip(join(path,'sources.json.gz'),items);
try {
    let used=0;
    for(const [i,item] of items.entries()) {
        try {
            await stat(fileFor(fold,'geometry',i));
            used+=(await readZip(fileFor(fold,'usage',i))).apiInputTokens;
            continue;
        }catch(e){if(e.code!=='ENOENT')throw e;}
        const encoder=await openReplay(undefined,join(cache,'modernbert-context/external-index-embeddings'),
            {lengthSafe:true,concurrency:3,maxNewTokens:spec.indexTokenCeiling-used});
        try {
            const doc=await ctx.api.chunk(item.source.raw,{...ctx.protocol.baseline,format:'markdown',includeHierarchy:true,
                sourceId:item.source.id,countTokens:tokenizer.countTokens,index:true,returnEmbedding:false,embedBatch:encoder.embed});
            const vectors=await encoder.embed(item.questions.map(q=>q.text));
            const built={...item,doc,canonical:s=>s,questions:item.questions.map((q,j)=>({...q,vector:vectors[j]}))};
            const row=describe(built,ctx.api,tokenizer,[],fold);
            await portable(built,fold,i);
            await writeZip(fileFor(fold,'usage',i),encoder.stats);
            await writeZip(fileFor(fold,'geometry',i),row);
            used+=encoder.stats.apiInputTokens;
            console.log('External paper',i+1,'/',items.length,item.source.id,item.questions.length,'questions');
        } finally {encoder.close();}
    }
    await freeze(join(path,'geometry-complete.json'),{studyId,sources:items.length});
}finally{tokenizer.close();}
