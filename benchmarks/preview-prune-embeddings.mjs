import assert from 'node:assert/strict';
import {join} from 'node:path';
import {embedWindows} from './window-baseline-embeddings.mjs';
import {dot} from './attention-context-adapter.mjs';
import {readJSON,writeJSON} from './preview-prune-common.mjs';

export async function embeddingStage(ctx,items,tokenizer,label) {
    const path=join(ctx.directory,'embeddings-'+label+'.json');let previous;
    try{previous=await readJSON(path);}catch(e){if(e.code!=='ENOENT')throw e;}
    const result=await embedWindows(ctx,items,tokenizer,label);
    if(previous) {
        assert.equal(previous.budgetSHA256,result.budgetSHA256);
        for(const key of ['apiRequests','apiInputs','apiInputTokens'])result.stats[key]+=previous.stats[key];
        await writeJSON(path,result);
    }
    return {label,stats:result.stats,budgetSHA256:result.budgetSHA256};
}
export async function cosineScores(ctx,data,fold) {
    const inputItems=[];
    for(const item of data.items) {
        const own=new Map(item.doc.index.embeddings),inputs=new Map();
        for(const p of item.previews)if(!p.reason) {
            assert.ok(p.coreVector,'Missing original core vector');
            for(const u of p.units) {
                const text=u.text.trim();
                if(!inputs.has(text))inputs.set(text,{text,vector:own.get(text),source:item.source.id,chunk:p.coreIndex,key:'unit'});
                u.embedding=inputs.get(text);
            }
        }
        inputItems.push({...item,windows:{windows:inputs}});
    }
    const result=await embeddingStage(ctx,inputItems,data.tokenizer,fold+'-units');
    for(const item of data.items)for(const p of item.previews)if(!p.reason) {
        const core=ctx.index.unit(p.coreVector,1536);
        for(const u of p.units)u.cosine=dot(core,ctx.index.unit(u.embedding.vector,1536));
    }
    return result;
}
