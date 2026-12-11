// Descriptive audit of the frozen nominee's eligible keep-all previews.
// Sampling uses metadata and seeded hashes, never text or retrieval outcomes.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {context,here,readJSON,readGzip,writeJSON,freezeJSON,hash} from './attention-refine-common.mjs';
import {score} from './attention-refine-recipes.mjs';
import {sourceItems,readOnlyBank,buildSource} from './attention-context-data.mjs';
import {describePreview} from './preview-prune-geometry.mjs';
import {openTokenizer} from './encoder.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';
import {sliceView,sourceSpans} from '../src/citations.js';

const ctx=await context();assert.equal(ctx.fingerprint,'ef2face9110047c40995');
const selection=await readJSON(join(ctx.directory,'selection.json')),recipe=selection.recipes[selection.winner];
const folds=['confirmation','fresh','holdout','replication'],rows=[],byFold=new Map();
const identity=p=>JSON.stringify([p.source,p.coreIndex]);
const seed='kept-context-review-2026-12-02';
for(const fold of folds) {
    const inputs=await readGzip(join(ctx.directory,'inputs-'+fold+'.json.gz'));
    const features=await readGzip(join(ctx.directory,'features-'+fold+'.json.gz'));
    assert.deepEqual(inputs.stamp,ctx.stamp);assert.deepEqual(features.stamp,ctx.stamp);assert.equal(inputs.inputHash,features.inputHash);
    const ip=new Map(inputs.inputs.map(p=>[identity(p),p])),fp=new Map(features.rows.map(p=>[identity(p),p]));
    const geometry=await readGzip(join(ctx.directory,'geometry-'+fold+'-final.json.gz'));
    byFold.set(fold,{ip,fp,geometry});
    for(const g of geometry)for(const r of g.retention[selection.winner])if(r.eligible&&r.available===r.retained) {
        const p=ip.get(identity({source:g.source,...r}));assert.ok(p&&!p.reason);
        rows.push({fold,source:g.source,domain:g.domain,coreIndex:r.coreIndex,selectorTokens:p.ids.length,
            contextTokens:r.available,units:r.kept.length,sampleHash:hash(JSON.stringify([seed,fold,g.source,r.coreIndex]))});
    }
}
assert.equal(rows.length,877);
const chosen=[];
for(const domain of [...new Set(rows.map(r=>r.domain))].sort()) {
    const candidates=rows.filter(r=>r.domain===domain).sort((a,b)=>a.sampleHash.localeCompare(b.sampleHash));
    const current=[],used=new Set();
    function take(pool,count) {
        for(let i=0;i<count;i++) {
            const available=pool.filter(p=>!current.includes(p));
            const next=available.find(p=>!used.has(p.source))??available[0];
            if(!next)break;current.push(next);used.add(next.source);
        }
    }
    take(candidates.filter(r=>r.selectorTokens<=256),2);
    take(candidates.filter(r=>r.selectorTokens>256),4-current.length);
    take(candidates,4-current.length);assert.equal(current.length,4);
    chosen.push(...current.map(r=>({...r,selection:'stratified'})));
}
// Keep the previously discussed greeting case distinct from the metadata sample.
const target=rows.find(r=>r.source==='qmsum-test-13'&&r.coreIndex===73);assert.ok(target);
if(!chosen.some(r=>r.fold===target.fold&&identity(r)===identity(target)))chosen.push({...target,selection:'previously-discussed-greeting'});
const note='Four eligible keep-all previews per domain. Up to two <=256 WordPieces, then fill with longer windows. Seeded hash order, preferring distinct sources within each domain. A previously discussed greeting example is added separately. This balanced diagnostic sample is not a random sample weighted by corpus frequency, and qualitative judgments are not retrieval validation.';
await freezeJSON(join(ctx.directory,'kept-context-sample.json'),{stamp:ctx.stamp,seed,note,chosen});
const tokenizer=openTokenizer(),selector=await selectorTokenizer(ctx.protocol),cases=[];
const overlap=(a,b)=>a.some(([x,y])=>b.some(([u,v])=>x<v&&u<y));
try {
    for(const fold of folds) {
        const needed=chosen.filter(r=>r.fold===fold);if(!needed.length)continue;
        const {ip,fp,geometry}=byFold.get(fold),bank=await readOnlyBank(fold,tokenizer);
        for(const spec of await sourceItems(fold)) {
            const wanted=needed.filter(r=>r.source===spec.source.id);if(!wanted.length)continue;
            const item=await buildSource(ctx,spec,bank,tokenizer);
            for(const c of wanted) {
                const p=describePreview(ctx,item,c.coreIndex,tokenizer,selector),input=ip.get(identity(c)),f=fp.get(identity(c));
                assert.equal(p.reason,null);assert.equal(p.inputHash,input.inputHash);assert.equal(p.inputHash,f.inputHash);
                const g=geometry.find(g=>g.source===c.source),w=g.arms[selection.winner].find(w=>w.coreIndex===c.coreIndex);
                assert.equal(p.view.text,w.text);assert.deepEqual(sourceSpans(p.view),w.raw);
                const questions=item.questions.map(({vector,...q})=>q);
                const coreKeys=Object.fromEntries(p.coreUnits.map(k=>[k,selector.tokenizer.decode(p.window.groups[k].map(i=>p.window.ids[i]))]));
                const units=p.units.map(u=>{
                    const features=f.units.find(x=>x.key===u.key);assert.ok(features);
                    const selectedScore=score({features},recipe,p);assert.ok(selectedScore>=recipe.threshold);
                    const pairs=features.pairs.map(pair=>{
                        const directions=[0,1].map(d=>pair.raw.slice(3).reduce((s,r)=>s+r[d],0)/3);
                        return {coreKey:pair.coreKey,coreText:coreKeys[pair.coreKey],gap:pair.gap,
                            forward:directions[0],reverse:directions[1],score:Math.max(...directions),layers:pair.raw};
                    }).sort((a,b)=>b.score-a.score);
                    assert.ok(Math.abs(selectedScore-pairs[0].score)<1e-10);
                    const view=sliceView(p.view,u.start,u.end),raw=sourceSpans(view),ranges=item.canonical(raw);
                    const evidenceQuestions=questions.filter(q=>(q.references??[q.ranges]).some(ref=>overlap(ranges,ref))).map(q=>q.id);
                    return {key:u.key,type:u.type,text:u.text,start:u.start,end:u.end,tokens:u.cost,
                        wordPieces:selector.encode(u.text).length,scoredWordPieces:p.window.groups[u.key].length,
                        position:u.end<=p.coreRange.start?'before':'after',raw,ranges,evidenceQuestions,
                        selectedScore,strongestPair:pairs[0]};
                });
                cases.push({...c,core:p.core.text,coreRange:p.coreRange,text:p.view.text,citations:p.view.citations,
                    tokens:p.tokens,selectorTokens:p.window.ids.length,coreWordPieces:selector.encode(p.core.text).length,
                    inputHash:p.inputHash,units,questions});
                console.log('Inspected',fold,c.source,c.coreIndex,units.length,'context units');
            }
        }
    }
    assert.equal(cases.length,chosen.length);
    cases.sort((a,b)=>chosen.indexOf(chosen.find(c=>c.fold===a.fold&&identity(c)===identity(a)))-chosen.indexOf(chosen.find(c=>c.fold===b.fold&&identity(c)===identity(b))));
    const census=Object.fromEntries([...new Set(rows.map(r=>r.domain))].sort().map(d=>{
        const xs=rows.filter(r=>r.domain===d);return [d,{keepAll:xs.length,short:xs.filter(r=>r.selectorTokens<=256).length,
            contextTokens:xs.reduce((s,r)=>s+r.contextTokens,0),units:xs.reduce((s,r)=>s+r.units,0)}];
    }));
    const result={date:'2026-12-02',run:ctx.fingerprint,note,recipe,census,modelCalls:0,embeddingCalls:0,
        codeSHA256:hash(await readFile(fileURLToPath(import.meta.url))),
        sampleSHA256:hash(await readFile(join(ctx.directory,'kept-context-sample.json'))),
        selectionSHA256:hash(await readFile(join(ctx.directory,'selection.json'))),cases};
    const target=join(here,'results/2026-12-02-kept-context-cases.json');await writeJSON(target,result);
    const lines=['# Eligible keep-all preview audit inputs','',note,''];
    for(const [i,c] of cases.entries()) {
        lines.push(`## ${i+1}. ${c.domain}: ${c.source} / ${c.coreIndex}`,'',
            `Selection: ${c.selection}; ${c.selectorTokens} WordPieces; ${c.contextTokens} removable context tokens; core follows.`,
            '',c.core,'','Context units:','');
        for(const u of c.units)lines.push(`- **${u.key}** (${u.position}; ${u.tokens} tokens; score ${u.selectedScore.toFixed(3)}; forward ${u.strongestPair.forward.toFixed(3)}, reverse ${u.strongestPair.reverse.toFixed(3)}; evidence overlaps ${JSON.stringify(u.evidenceQuestions)}): ${u.text.replaceAll('\n',' ↵ ')}`);
        lines.push('','Benchmark questions for this source:','',...c.questions.map(q=>'- '+q.id+': '+q.text),'');
    }
    await writeFile(join(ctx.directory,'kept-context-review-input.md'),lines.join('\n'));
    console.log('Saved',target,'cases',cases.length,'units',cases.reduce((s,c)=>s+c.units.length,0));
}finally{tokenizer.close();}
