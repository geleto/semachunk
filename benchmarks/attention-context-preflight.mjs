import assert from 'node:assert/strict';
import {join} from 'node:path';
import {context,hash,readGzip,writeJSON,writeGzip,freezeJSON,here} from './attention-context-common.mjs';
import {prepare} from './attention-context-data.mjs';
import {adapter,evaluate} from './attention-context-adapter.mjs';
import {unitCover,edgeWindow} from './attention-context-units.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';

const ctx=await context(),fold='development',started=performance.now();
const {items,tokenizer}=await prepare(ctx,fold),selector=await selectorTokenizer(ctx.protocol);
try {
    const boundaries=[],sources=[];
    for(const item of items) {
        item.adapter=await adapter(ctx,item,tokenizer.countTokens);
        const covers=item.doc.chunks.map(c=>c.layout==='semantic'?unitCover(item.doc,c):null);
        for(const b of item.adapter.boundaries) {
            const built=edgeWindow(covers[b.left],covers[b.right],selector,ctx.protocol.selector.maxTokens);
            boundaries.push({...b,...built});
        }
        sources.push({source:item.source.id,semanticCores:covers.filter(Boolean).length,
            zeroUnitCores:covers.filter(c=>c&&!c.units.length).length,
            coreWordPieces:covers.filter(Boolean).map(c=>selector.encode(c.text).length+2),
            unitTypes:Object.fromEntries([...new Set(covers.filter(Boolean).flatMap(c=>c.units.map(u=>u.type)))].map(t=>
                [t,covers.filter(Boolean).reduce((s,c)=>s+c.units.filter(u=>u.type===t).length,0)]))});
    }
    const historical=await readGzip(join(here,'.cache/semantic-merge-only/development/semantic512-t015-read512.json.gz'));
    let equalGeometry=0,equalVectors=0;
    for(const item of items) {
        const old=historical.geometry.find(g=>g.source===item.source.id);
        assert.ok(old);assert.equal(old.rawHash,item.geometry.rawHash);assert.equal(old.sourceHash,item.geometry.sourceHash);
        if(JSON.stringify(old.cores)===JSON.stringify(item.geometry.cores))equalGeometry++;
        const a=new Map(old.vectorDigests),b=new Map(item.geometry.vectorDigests);
        if(a.size===b.size&&[...a].every(([h,v])=>b.get(h)===v))equalVectors++;
    }
    const inputs=boundaries.filter(b=>b.window).map(b=>hash(JSON.stringify([b.window.ids,b.window.groups])));
    const reasons={};
    for(const b of boundaries)reasons[b.reason??'scorable']=(reasons[b.reason??'scorable']??0)+1;
    const census={sources:sources.length,semanticCores:sources.reduce((s,x)=>s+x.semanticCores,0),
        eligibleBoundaries:boundaries.length,uniqueScorableInputs:new Set(inputs).size,reasons,
        endpointSignatures:Object.fromEntries([...new Set(boundaries.map(b=>b.weights.join(',')))].map(s=>
            [s,boundaries.filter(b=>b.weights.join(',')===s).length])),
        historical:{sources:items.length,equalGeometry,equalVectors,stamp:historical.stamp},
        coreFits256:sources.reduce((s,x)=>s+x.coreWordPieces.filter(n=>n<=256).length,0),
        coreFits512:sources.reduce((s,x)=>s+x.coreWordPieces.filter(n=>n<=512).length,0),
        zeroUnitCores:sources.reduce((s,x)=>s+x.zeroUnitCores,0),seconds:(performance.now()-started)/1000,
        rss:process.memoryUsage().rss};
    await freezeJSON(join(ctx.directory,'boundaries-development.json'),boundaries);
    await writeJSON(join(ctx.directory,'census-development.json'),{...census,details:sources});
    console.log('Census',JSON.stringify(census));
    const run=await evaluate(ctx,items,fold,tokenizer.countTokens,{keep:()=>true,drop:()=>false},{parity:true});
    await writeGzip(join(ctx.directory,'baseline-development.json.gz'),{stamp:ctx.stamp,run,parity:true});
    console.log('Public all-keep parity passed:',run.questions.length,'queries x dense/default');
    console.log('Artifacts:',ctx.directory);
}finally{tokenizer.close();}
