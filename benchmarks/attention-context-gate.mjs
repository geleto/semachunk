import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {context,root,here,hash,readJSON,readGzip,writeJSON,writeGzip,freezeJSON,withinLimits} from './attention-context-common.mjs';
import {prepare} from './attention-context-data.mjs';
import {adapter,evaluate} from './attention-context-adapter.mjs';
import {unitCover,edgeWindow} from './attention-context-units.mjs';
import {selectorTokenizer,attentionModel,boundaryScore,attentionDiagnostics} from './attention-context-runtime/model.mjs';
import {calibrate,thresholdMask,matchedCosineMask,randomMask,maskStats,armName} from './attention-context-gates.mjs';

const args=process.argv.slice(2),fold=args[0]??'development',phase=args[1]??'candidates';
assert.ok(['candidates','final'].includes(phase));
const ctx=await context();assert.ok(ctx.protocol.folds.includes(fold));
assert.ok(phase==='final'||fold==='development');
assert.equal(ctx.protocol.fixtureGate.enforced,false,'Real retrieval requires the explicit protocol override');
const target=join(ctx.directory,phase+'-'+fold+'.json.gz');
try {
    const cached=await readGzip(target);assert.deepEqual(cached.stamp,ctx.stamp);
    console.log('Completed artifact already exists:',target);process.exit(0);
}catch(e){if(e.code!=='ENOENT')throw e;}
const selection=phase==='final'?await readJSON(join(ctx.directory,'selection.json')):null;
if(selection)assert.deepEqual(selection.stamp,ctx.stamp);
const started=performance.now(),{items,tokenizer}=await prepare(ctx,fold);
try {
    const selector=await selectorTokenizer(ctx.protocol),boundaries=[];
    for(const item of items) {
        item.adapter=await adapter(ctx,item,tokenizer.countTokens);
        const covers=item.doc.chunks.map(c=>c.layout==='semantic'?unitCover(item.doc,c):null);
        for(const b of item.adapter.boundaries) {
            const built=edgeWindow(covers[b.left],covers[b.right],selector,ctx.protocol.selector.maxTokens);
            boundaries.push({...b,cutReason:'unknown',capacityReason:built.reason,scorable:!!built.window,
                window:built.window,minimumTokens:built.tokens});
        }
    }
    const historical=await readGzip(join(here,'.cache/semantic-merge-only',fold,'semantic512-t015-read512.json.gz'));
    for(const item of items) {
        const old=historical.geometry.find(g=>g.source===item.source.id);assert.ok(old);
        assert.equal(old.rawHash,item.geometry.rawHash);assert.equal(old.sourceHash,item.geometry.sourceHash);
        assert.deepEqual(old.cores,item.geometry.cores,'Historical geometry changed');
        assert.deepEqual(new Map(old.vectorDigests),new Map(item.geometry.vectorDigests),'Historical vectors changed');
    }
    console.log(fold,'prepared',items.length,'sources;',boundaries.length,'eligible boundaries,',
        boundaries.filter(b=>b.scorable).length,'scorable; historical geometry/vectors match');
    const kernelHash=hash(await readFile(join(here,'attention-context-runtime/model.mjs')));
    const scoreRoot=join(root,'boundary-scores',hash(JSON.stringify({
        selector:ctx.protocol.selector,runtime:ctx.stamp.runtimeLockHash,kernelHash,node:ctx.stamp.node
    })).slice(0,20));
    await mkdir(scoreRoot,{recursive:true});
    const pending=new Map();
    let cacheHits=0;
    for(const b of boundaries) {
        if(!b.scorable)continue;
        const w=b.window;
        b.scoreKey=hash(JSON.stringify([w.ids,w.groups,w.left,w.right]));
        try {
            const saved=await readJSON(join(scoreRoot,b.scoreKey+'.json'));
            assert.equal(saved.key,b.scoreKey);assert.ok(Number.isFinite(saved.attention));
            b.attention=saved.attention;b.diagnostics=saved.diagnostics;cacheHits++;
        }catch(e) {
            if(e.code!=='ENOENT')throw e;
            if(!pending.has(b.scoreKey))pending.set(b.scoreKey,[]);
            pending.get(b.scoreKey).push(b);
        }
    }
    let inference={calls:0,modelMs:0,peakRss:0},projection=null;
    if(pending.size) {
        const inferenceStarted=performance.now(),model=await attentionModel(ctx.protocol);
        try {
            const contract=await model.contract(selector.assemble([{text:'The lamp is on. The switch is red.',unit:'contract'}]));
            await writeJSON(join(ctx.directory,'model-contract-'+fold+'.json'),contract);
            const ordered=[...pending.values()].sort((a,b)=>a[0].window.ids.length-b[0].window.ids.length);
            const sample=[...new Set(Array.from({length:Math.min(8,ordered.length)},(_,i)=>
                Math.floor(i*(ordered.length-1)/Math.max(1,Math.min(8,ordered.length)-1))))].map(i=>ordered[i]);
            const sampleSet=new Set(sample),schedule=[...sample,...ordered.filter(v=>!sampleSet.has(v))];
            const timed=performance.now();
            for(const [i,occurrences] of schedule.entries()) {
                const b=occurrences[0],w=b.window,result=await model.forward(w);
                let score;
                try {
                    score={key:b.scoreKey,attention:boundaryScore(result.output,w,w.left,w.right,ctx.protocol.selector.layers),
                        diagnostics:attentionDiagnostics(result.output,w,w.left,w.right,ctx.protocol.selector.layers)};
                    assert.ok(Number.isFinite(score.attention));
                }finally{result.dispose();}
                await freezeJSON(join(scoreRoot,b.scoreKey+'.json'),score);
                for(const occurrence of occurrences){occurrence.attention=score.attention;occurrence.diagnostics=score.diagnostics;}
                withinLimits(inferenceStarted,ctx.protocol);
                if(i+1===sample.length) {
                    projection={sample:sample.length,uniqueInputs:pending.size,sampleSeconds:(performance.now()-timed)/1000};
                    projection.projectedSeconds=projection.sampleSeconds/sample.length*pending.size;
                    assert.ok(projection.projectedSeconds<ctx.protocol.selector.maxSeconds,'Projected selector budget exceeded');
                    console.log(fold,'selector projection',JSON.stringify(projection));
                }
                if((i+1)%200===0)console.log(fold,'attention',i+1+'/'+schedule.length);
            }
            inference=model.stats();
        }finally{await model.close();}
    }
    const calibrationFile=join(ctx.directory,'calibration.json');
    let calibration;
    if(phase==='candidates') {
        calibration={stamp:ctx.stamp,thresholds:{}};
        for(const field of ['attention','cosine'])for(const target of ctx.protocol.dropTargets)
            calibration.thresholds[field+'-'+target]=calibrate(boundaries,field,target);
        await freezeJSON(calibrationFile,calibration);
    }else{
        calibration=await readJSON(calibrationFile);assert.deepEqual(calibration.stamp,ctx.stamp);
    }
    const arms={keep:{keep:()=>true},drop:{keep:()=>false}},armMetadata={},masks={};
    function add(field,target,policy) {
        const name=armName(field,target,policy),threshold=calibration.thresholds[field+'-'+target].threshold;
        const mask=thresholdMask(boundaries,field,threshold);masks[name]=mask;
        arms[name]={keep:id=>{assert.ok(mask.has(id));return mask.get(id);},policy};
        armMetadata[name]={field,target,policy,threshold,...maskStats(boundaries,mask,items)};
        return name;
    }
    if(phase==='candidates') {
        for(const field of ['attention','cosine'])for(const target of ctx.protocol.dropTargets)
            for(const policy of ctx.protocol.singleSurvivor)add(field,target,policy);
    }else {
        for(const nominee of [selection.attention,selection.cosine]) {
            const recipe=selection.recipes[nominee];
            assert.equal(add(recipe.field,recipe.target,recipe.policy),nominee);
        }
        const mask=masks[selection.attention],policy=selection.recipes[selection.attention].policy;
        const matched=matchedCosineMask(boundaries,mask);
        masks['cosine-rate-matched']=matched;
        arms['cosine-rate-matched']={keep:id=>matched.get(id),policy};
        armMetadata['cosine-rate-matched']={diagnostic:true,policy,...maskStats(boundaries,matched,items)};
        for(const seed of ctx.protocol.randomSeeds) {
            const shuffled=randomMask(boundaries,mask,seed),name='random'+String(seed).padStart(2,'0');
            masks[name]=shuffled.mask;arms[name]={keep:id=>shuffled.mask.get(id),policy};
            armMetadata[name]={seed,policy,...maskStats(boundaries,shuffled.mask,items),strata:shuffled.stats};
        }
    }
    const boundaryRows=boundaries.map(({window,...b})=>({...b,tokens:window?.ids.length,
        sideTokens:window?.sideTokens,units:window?[window.left.length,window.right.length]:undefined,
        decisions:Object.fromEntries(Object.entries(masks).map(([name,m])=>[name,m.get(b.id)])),
        coreRanges:[b.left,b.right].map(i=>{
            const item=items.find(d=>d.source.id===b.source);
            return item.canonical(item.geometry.cores[i].raw);
        })}));
    await freezeJSON(join(ctx.directory,'boundaries-'+phase+'-'+fold+'.json'),boundaryRows);
    const run=await evaluate(ctx,items,fold,tokenizer.countTokens,arms,{parity:true});
    const runs=[run];
    if(phase==='final') {
        const focused=Object.fromEntries(Object.entries(arms).filter(([name])=>!name.startsWith('random')));
        if(!['development','confirmation'].includes(fold))
            runs.push(await evaluate(ctx,items,fold,tokenizer.countTokens,focused,{shared:true}));
        runs.push(await evaluate(ctx,items,fold,tokenizer.countTokens,focused,{semanticOnly:true,modes:[false]}));
    }
    const output={stamp:ctx.stamp,phase,fold,arms:armMetadata,runs,parity:true,
        sources:items.length,semanticCores:items.reduce((s,i)=>s+i.doc.chunks.filter(c=>c.layout==='semantic').length,0),
        inference,projection,cacheHits,newEmbeddingTokens:0,
        seconds:(performance.now()-started)/1000};
    await writeGzip(target,output);
    console.log('Saved',target,';',run.questions.length,'queries;',Math.round(output.seconds)+'s;',JSON.stringify(inference));
    console.log('RUN_DIRECTORY='+ctx.directory);
}finally{tokenizer.close();}
