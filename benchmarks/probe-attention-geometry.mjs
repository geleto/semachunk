// Post-hoc diagnostic: fixed relation pairs, varying only padding/placement.
// This does not nominate a scorer, change thresholds, or rerun retrieval.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {context,readJSON,writeJSON,hash,here} from './preview-prune-common.mjs';
import {selectorTokenizer,attentionModel,boundaryScore} from './attention-context-runtime/model.mjs';

const ctx=await context();assert.equal(ctx.fingerprint,'cecd7f418421921b6975');
const selector=await selectorTokenizer(ctx.protocol);
const fixtures=await readJSON(join(here,'attention-context-fixtures.json'));
const inputs=[];
for(const f of fixtures.cases)for(const target of [128,256,512]) {
    assert.equal(selector.encode(f.relevant).length,selector.encode(f.distractor).length);
    const padding=[];
    for(let i=0;;i++) {
        const next=fixtures.padding[i%fixtures.padding.length];
        if(selector.encode([...padding,next,f.core,f.relevant].join('\n\n')).length+2>target)break;
        padding.push(next);
    }
    const half=Math.floor(padding.length/2);
    const units=padding.map((text,i)=>({text,unit:'padding-'+i}));
    const before=units.slice(0,half),after=units.slice(half);
    for(const placement of ['adjacent','separated'])for(const kind of ['relevant','distractor']) {
        const core={text:f.core,unit:'core'},candidate={text:f[kind],unit:'candidate'};
        const ordered=f.coreFirst ?
            placement==='adjacent'?[...before,core,candidate,...after]:[...before,core,...after,candidate] :
            placement==='adjacent'?[...before,candidate,core,...after]:[candidate,...before,core,...after];
        const window=selector.assemble(ordered.flatMap((s,i)=>i?[{text:'\n\n'},s]:[s]),512);
        assert.ok(window.fits);
        inputs.push({id:f.id,family:f.family,target,placement,kind,padding:padding.length,window});
    }
}
for(let i=0;i<inputs.length;i+=4) {
    assert.ok(inputs.slice(i,i+4).every(x=>x.window.ids.length===inputs[i].window.ids.length));
}
const destination=join(ctx.directory,'geometry-probe-inputs.json');
// A separate diagnostic artifact; no measured protocol is changed.
const inputHash=hash(JSON.stringify(inputs));
try{assert.equal((await readJSON(destination)).inputHash,inputHash);}
catch(e){if(e.code!=='ENOENT')throw e;await writeJSON(destination,{inputHash,inputs});}
const model=await attentionModel(ctx.protocol),rows=[];
try {
    for(const {window,...spec} of inputs) {
        const result=await model.forward(window);
        try {
            const layers=Array.from({length:6},(_,i)=>boundaryScore(result.output,window,['core'],['candidate'],[i]));
            const score=boundaryScore(result.output,window,['core'],['candidate'],[0,1,2,3,4,5]);
            const withPadding=boundaryScore(result.output,window,Object.keys(window.groups).filter(k=>k!=='candidate'),['candidate'],[0,1,2,3,4,5]);
            rows.push({...spec,tokens:window.ids.length,corePositions:window.groups.core,candidatePositions:window.groups.candidate,
                score,kept:score>=.5,layers,scoreIncludingPaddingAsCore:withPadding});
        }finally{result.dispose();}
    }
    const summary=[];
    for(const target of [128,256,512])for(const placement of ['adjacent','separated']) {
        const r=rows.filter(r=>r.target===target&&r.placement===placement),pairs=fixtures.cases.map(f=>r.filter(x=>x.id===f.id));
        summary.push({target,placement,relevantKept:r.filter(r=>r.kind==='relevant'&&r.kept).length,
            distractorsKept:r.filter(r=>r.kind==='distractor'&&r.kept).length,
            strictWins:pairs.filter(pair=>pair.find(r=>r.kind==='relevant').score>pair.find(r=>r.kind==='distractor').score).length});
    }
    const output=join(here,'results/2026-12-02-attention-geometry-probe.json');
    await writeJSON(output,{date:'2026-12-02',run:ctx.fingerprint,threshold:.5,
        codeSHA256:hash(await readFile(fileURLToPath(import.meta.url))),inputHash,
        description:'Same twelve frozen relation pairs. Complete sentences of neutral padding fill up to 128/256/512 WordPieces. Within each pair/length, adjacent and separated placements contain exactly the same text units and total tokens, preserve core/candidate ordering, and keep the core at the same position. Only the candidate moves across padding. The primary relation is scored against the actual core sentence only. Diagnostic, not validation or tuning.',
        summary,rows,stats:model.stats()});
    console.log(JSON.stringify(summary,null,2));console.log('Saved',output,JSON.stringify(model.stats()));
}finally{await model.close();}
