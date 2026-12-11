// Post-hoc explanation of the frozen preview-pruning run. No threshold tuning,
// retrieval reruns, new embedding calls, or changes to the measured implementation.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {context,readJSON,readGzip,writeJSON,hash,here} from './preview-prune-common.mjs';
import {sourceItems,readOnlyBank,buildSource} from './attention-context-data.mjs';
import {openTokenizer} from './encoder.mjs';
import {selectorTokenizer,attentionModel,boundaryScore} from './attention-context-runtime/model.mjs';
import {describePreview,retainedView,selectUnits} from './preview-prune-geometry.mjs';
import {sourceSpans} from '../src/citations.js';

const ctx=await context();
assert.equal(ctx.fingerprint,'cecd7f418421921b6975');
const selection=await readJSON(join(ctx.directory,'selection.json'));
const report=await readJSON(join(here,'results/2026-12-02-preview-prune.json'));
const folds=['confirmation','fresh','holdout','replication'];
const cases=new Map(),geometry=new Map(),scoreRows=new Map();
const id=(fold,source,coreIndex)=>JSON.stringify([fold,source,coreIndex]);
function add(fold,g,row,reason,question) {
    const key=id(fold,g.source,row.coreIndex);
    if(!cases.has(key))cases.set(key,{fold,source:g.source,domain:g.domain,coreIndex:row.coreIndex,
        outcome:row.retained===0?'none':row.retained===row.available?'all':'some',reasons:[],questions:[]});
    const c=cases.get(key);
    if(!c.reasons.includes(reason))c.reasons.push(reason);
    if(question&&!c.questions.some(q=>q.id===question.id))c.questions.push(question);
}
const sampled=new Set();
for(const fold of folds) {
    const gs=await readGzip(join(ctx.directory,'geometry-'+fold+'-final.json.gz'));
    const att=await readGzip(join(ctx.directory,'attention-'+fold+'.json.gz'));
    att.rows.forEach(r=>scoreRows.set(id(fold,r.source,r.coreIndex),r));
    geometry.set(fold,gs);
    for(const g of gs)for(const row of g.retention[selection.attention]) {
        if(!row.eligible)continue;
        if(row.retained===0)add(fold,g,row,'Every all-context-removed validation preview');
        else {
            const outcome=row.retained===row.available?'all':'some',key=g.domain+'/'+outcome;
            if(!sampled.has(key)){sampled.add(key);add(fold,g,row,'First '+outcome+' example in this domain, in frozen source/core order');}
        }
    }
    const raw=await readGzip(join(ctx.directory,'results-'+fold+'-final.json.gz'));
    const run=raw.runs.find(r=>r.composition==='windows');
    const examples=Object.values(report.evidenceDiagnostic.examples).filter(e=>e.fold===fold);
    for(const ex of examples) {
        const q=run.questions.find(q=>q.source===ex.source&&q.id===ex.id);
        const g=gs.find(g=>g.source===ex.source);
        for(const arm of ['unpruned',selection.attention])for(const mode of ['dense','default']) {
            for(const index of q.hits[arm+'/'+mode]) {
                const v=run.views[index];if(v.source!==g.source)continue;
                const w=g.arms[arm].find(w=>w.text===v.text&&JSON.stringify(w.raw)===JSON.stringify(v.raw));
                assert.ok(w);
                const row=g.retention[selection.attention].find(r=>r.coreIndex===w.coreIndex);
                if(row.eligible&&row.retained<row.available)add(fold,g,row,'Changed preview in a recorded gain/loss example',
                    {id:q.id,text:q.text,referenceRanges:q.references??[q.ranges],diagnostic:ex});
            }
        }
    }
}
console.log('Selected',cases.size,'previews across',new Set([...cases.values()].map(c=>c.fold+'/'+c.source)).size,'sources');

const tokenizer=openTokenizer(),selector=await selectorTokenizer(ctx.protocol),model=await attentionModel(ctx.protocol);
const special=new Set(selector.tokenizer.all_special_ids);
const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
const tok=(window,indices)=>indices.map(i=>({index:i,piece:selector.token(window.ids[i])}));
function pairDetails(output,window,a,b) {
    const W=window.ids.length,heads=[],layers=[];
    for(let l=0;l<6;l++) {
        const data=output['attentions.'+l].data,lh=[];
        for(let h=0;h<12;h++) {
            let forward=0,backward=0;
            for(const i of a)for(const j of b) {
                forward+=data[(h*W+i)*W+j];backward+=data[(h*W+j)*W+i];
            }
            const c2u=W*forward/(a.length*b.length),u2c=W*backward/(a.length*b.length);
            const row={layer:l+1,head:h+1,coreToContext:c2u,contextToCore:u2c,symmetric:(c2u+u2c)/2};
            heads.push(row);lh.push(row);
        }
        layers.push({layer:l+1,coreToContext:mean(lh.map(x=>x.coreToContext)),
            contextToCore:mean(lh.map(x=>x.contextToCore)),symmetric:mean(lh.map(x=>x.symmetric))});
    }
    const tokenLinks=[];
    for(const i of a)for(const j of b) {
        let f=0,bk=0;
        for(let l=0;l<6;l++)for(let h=0;h<12;h++) {
            const data=output['attentions.'+l].data;
            f+=data[(h*W+i)*W+j];bk+=data[(h*W+j)*W+i];
        }
        tokenLinks.push({core:{index:i,piece:selector.token(window.ids[i])},context:{index:j,piece:selector.token(window.ids[j])},
            coreToContext:W*f/72,contextToCore:W*bk/72,symmetric:W*(f+bk)/144});
    }
    tokenLinks.sort((a,b)=>b.symmetric-a.symmetric);
    const mass={coreToContext:mean(heads.map(x=>x.coreToContext))*b.length/W,
        contextToCore:mean(heads.map(x=>x.contextToCore))*a.length/W};
    return {score:mean(heads.map(x=>x.symmetric)),coreToContext:mean(heads.map(x=>x.coreToContext)),
        contextToCore:mean(heads.map(x=>x.contextToCore)),mass,layers,heads,
        strongestTokenLinks:tokenLinks.slice(0,8)};
}
function sinks(output,window,indices) {
    const W=window.ids.length,out=[];
    for(let l=0;l<6;l++) {
        const data=output['attentions.'+l].data;
        let specialMass=0,sepMass=0,clsMass=0,unscoredMass=0;
        const destinations=new Float64Array(W);
        for(let h=0;h<12;h++)for(const i of indices)for(let j=0;j<W;j++) {
            const v=data[(h*W+i)*W+j];destinations[j]+=v;
            if(special.has(window.ids[j]))specialMass+=v;
            if(selector.token(window.ids[j])==='[SEP]')sepMass+=v;
            if(selector.token(window.ids[j])==='[CLS]')clsMass+=v;
            if(!selector.scoreable(window.ids[j]))unscoredMass+=v;
        }
        const denom=12*indices.length;
        out.push({layer:l+1,specialMass:specialMass/denom,sepMass:sepMass/denom,clsMass:clsMass/denom,
            unscoredMass:unscoredMass/denom,
            topDestinations:[...destinations].map((mass,index)=>({index,piece:selector.token(window.ids[index]),mass:mass/denom}))
                .sort((a,b)=>b.mass-a.mass).slice(0,5)});
    }
    return out;
}
let outputContract;
const rows=[];
try {
    for(const fold of folds) {
        const wanted=[...cases.values()].filter(c=>c.fold===fold);
        if(!wanted.length)continue;
        const bank=await readOnlyBank(fold,tokenizer);
        const sources=await sourceItems(fold);
        for(const source of sources) {
            const current=wanted.filter(c=>c.source===source.source.id);if(!current.length)continue;
            console.log('Inspecting',fold,source.source.id,current.map(c=>c.coreIndex));
            const item=await buildSource(ctx,source,bank,tokenizer);
            for(const c of current) {
                const preview=describePreview(ctx,item,c.coreIndex,tokenizer,selector);
                assert.equal(preview.reason,null);
                const g=geometry.get(fold).find(g=>g.source===c.source);
                const original=g.arms.unpruned.find(w=>w.coreIndex===c.coreIndex);
                assert.equal(preview.view.text,original.text);
                assert.deepEqual(sourceSpans(preview.view),original.raw);
                const cached=new Map(scoreRows.get(id(fold,c.source,c.coreIndex)).scores);
                for(const u of preview.units)u.attention=cached.get(u.key);
                const kept=selectUnits(preview,{method:'attention',threshold:selection.threshold});
                const actual=retainedView(preview,kept,tokenizer.countTokens);
                const selected=g.arms[selection.attention].find(w=>w.coreIndex===c.coreIndex);
                assert.equal(actual.text,selected.text);
                const result=await model.forward(preview.window);
                try {
                    outputContract??=Object.fromEntries(Object.entries(result.output).map(([k,v])=>[k,v.dims]));
                    const units=[];
                    for(const u of preview.units) {
                        const pairs=preview.coreUnits.map(key=>({coreKey:key,
                            ...pairDetails(result.output,preview.window,preview.window.groups[key],preview.window.groups[u.key])}));
                        pairs.sort((a,b)=>b.score-a.score);
                        const score=boundaryScore(result.output,preview.window,preview.coreUnits,[u.key],ctx.protocol.selector.layers);
                        assert.ok(Math.abs(score-u.attention)<1e-6,'Cached score changed');
                        assert.ok(Math.abs(pairs[0].score-score)<1e-10);
                        units.push({key:u.key,type:u.type,text:u.text,start:u.start,end:u.end,cost:u.cost,
                            score,kept:kept.has(u.key),pairs,
                            coreToContext:Math.max(...pairs.map(p=>p.coreToContext)),
                            contextToCore:Math.max(...pairs.map(p=>p.contextToCore)),
                            lastThreeLayers:Math.max(...pairs.map(p=>mean(p.layers.slice(3).map(l=>l.symmetric)))),
                            firstThreeLayers:Math.max(...pairs.map(p=>mean(p.layers.slice(0,3).map(l=>l.symmetric)))),
                            sinks:sinks(result.output,preview.window,preview.window.groups[u.key])});
                    }
                    rows.push({...c,core:preview.core.text,originalText:preview.view.text,retainedText:actual.text,
                        coreRange:preview.coreRange,selectorTokens:preview.window.ids.length,retrievalTokens:preview.tokens,
                        threshold:selection.threshold,inputHash:preview.inputHash,
                        coreUnits:preview.coreUnits.map(key=>({key,tokens:tok(preview.window,preview.window.groups[key])})),
                        units,coreSinks:sinks(result.output,preview.window,preview.coreUnits.flatMap(k=>preview.window.groups[k]))});
                }finally{result.dispose();}
            }
        }
    }
    assert.equal(rows.length,cases.size);
    const output=join(here,'results/2026-12-02-preview-attention-inspection.json');
    await writeJSON(output,{date:'2026-12-02',run:ctx.fingerprint,threshold:selection.threshold,
        codeSHA256:hash(await readFile(fileURLToPath(import.meta.url))),
        originalReportSHA256:hash(await readFile(join(here,'results/2026-12-02-preview-prune.json'))),
        selection:'All 11 all-context-removed validation previews; first all/some example per domain in frozen order; changed previews returned in either mode for the recorded gain/loss examples. This is a diagnostic sample, not a representative accuracy estimate or a new tuning set.',
        units:'Direction scores are length-scaled attention densities, not probabilities. Raw attention mass is separate. Layer/head indices are one-based.',
        outputContract,stats:model.stats(),cases:rows});
    console.log('Saved',output,'cases',rows.length,JSON.stringify(model.stats()));
}finally{tokenizer.close();await model.close();}
