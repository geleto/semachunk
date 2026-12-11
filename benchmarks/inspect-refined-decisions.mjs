// Post-hoc explanation of already frozen nominees. No retrieval or tuning.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {context,here,readJSON,readGzip,writeJSON,hash} from './attention-refine-common.mjs';
import {score,guarded} from './attention-refine-recipes.mjs';

const ctx=await context(),selection=await readJSON(join(ctx.directory,'selection.json'));
assert.deepEqual(selection.stamp,ctx.stamp);
const old=await readJSON(join(here,'results/2026-12-02-preview-attention-inspection.json'));
const recipes=Object.fromEntries(Object.entries(selection.recipes).filter(([,r])=>!['cosine','drop'].includes(r.method)));
for(const [name,weights] of Object.entries({'forward-at-.5':[1,0,0],'reverse-at-.5':[0,1,0],'maximum-at-.5':[0,0,1]}))
    recipes[name]={method:'feature',feature:'raw',pool:'all',weights,threshold:.5,family:'diagnostic'};
const identity=r=>JSON.stringify([r.source,r.coreIndex]),cases=[];
function decision(u,p,r) {
    const guard=guarded(p,r.guard),s=r.method==='unpruned'?null:score(u,r,p);
    return {score:s,guarded:guard,kept:r.method==='unpruned'||guard||s>=r.threshold};
}
const directions={all:{},before:{},after:{},overlap:{}};
for(const fold of ['confirmation','fresh','holdout','replication']) {
    const input=await readGzip(join(ctx.directory,'inputs-'+fold+'.json.gz'));
    const feature=await readGzip(join(ctx.directory,'features-'+fold+'.json.gz'));
    assert.deepEqual(feature.stamp,ctx.stamp);assert.equal(input.inputHash,feature.inputHash);
    const ip=new Map(input.inputs.map(r=>[identity(r),r])),fp=new Map(feature.rows.map(r=>[identity(r),r]));
    for(const c of old.cases.filter(c=>c.fold===fold)) {
        const p=ip.get(identity(c)),f=fp.get(identity(c));assert.equal(p.inputHash,c.inputHash);assert.equal(f.inputHash,c.inputHash);
        p.window={ids:p.ids};assert.equal(c.selectorTokens,p.ids.length);
        const units=c.units.map(u=>{
            const ft=f.units.find(x=>x.key===u.key);assert.ok(ft);
            const inputUnit={attention:u.score,features:ft};
            const decisions=Object.fromEntries(Object.entries(recipes).map(([n,r])=>[n,decision(inputUnit,p,r)]));
            assert.equal(decisions.current.kept,u.kept);
            const pair=u.pairs[0],label=pair.coreToContext>=.5?'forward-only':pair.contextToCore>=.5?'reverse-only':'both-below';
            const position=u.end<=c.coreRange.start?'before':u.start>=c.coreRange.end?'after':'overlap';
            if(!u.kept)for(const category of ['all',position])directions[category][label]=(directions[category][label]??0)+1;
            return {key:u.key,type:u.type,text:u.text,start:u.start,end:u.end,cost:u.cost,position,
                originallyKept:u.kept,originalScore:u.score,symmetricWinningPair:{coreKey:pair.coreKey,
                    forward:pair.coreToContext,reverse:pair.contextToCore},decisions};
        });
        cases.push({fold,source:c.source,domain:c.domain,coreIndex:c.coreIndex,core:c.core,coreRange:c.coreRange,
            coreTokens:p.coreTokens,structure:p.structure,selectorTokens:c.selectorTokens,originalOutcome:c.outcome,questions:c.questions,units});
    }
}
assert.equal(cases.length,old.cases.length);
const changes=Object.fromEntries(Object.keys(recipes).map(n=>{
    const units=cases.flatMap(c=>c.units);return [n,{restored:units.filter(u=>!u.originallyKept&&u.decisions[n].kept).length,
        newlyRemoved:units.filter(u=>u.originallyKept&&!u.decisions[n].kept).length,
        originallyRemoved:units.filter(u=>!u.originallyKept).length,total:units.length,
        guardedPreviews:cases.filter(c=>c.units.some(u=>u.decisions[n].guarded)).length}];
}));

const probe=await readGzip(join(ctx.directory,'geometry-probe-features.json.gz'));
assert.deepEqual(probe.stamp,ctx.stamp);
const rows=probe.rows.map(row=>({...row,features:undefined,decisions:Object.fromEntries(Object.entries(recipes).map(([n,r])=>
    [n,decision({attention:row.attention,features:row.features},{coreTokens:row.coreTokens,structure:false,window:{ids:Array(row.tokens)}},r)]))}));
const geometry=[];
for(const target of [128,256,512])for(const name of Object.keys(recipes)) {
    const selected=rows.filter(r=>r.target===target),find=(id,placement,kind)=>selected.find(r=>r.id===id&&r.placement===placement&&r.kind===kind);
    const ids=[...new Set(selected.map(r=>r.id))],stats={target,name,fixtures:ids.length,placements:{}};
    for(const placement of ['adjacent','separated']) {
        const r=selected.filter(r=>r.placement===placement),d=kind=>r.filter(x=>x.kind===kind);
        stats.placements[placement]={relevantKept:d('relevant').filter(x=>x.decisions[name].kept).length,
            distractorsKept:d('distractor').filter(x=>x.decisions[name].kept).length,
            strictRelationWins:name==='unpruned'?null:ids.filter(id=>find(id,placement,'relevant').decisions[name].score>find(id,placement,'distractor').decisions[name].score).length,
            guarded:r.filter(x=>x.decisions[name].guarded).length};
    }
    stats.nearDistractorAboveFarRelevant=name==='unpruned'?null:ids.filter(id=>find(id,'adjacent','distractor').decisions[name].score>find(id,'separated','relevant').decisions[name].score).length;
    geometry.push(stats);
}
const result={date:'2026-12-02',run:ctx.fingerprint,selectionSHA256:hash(await readFile(join(ctx.directory,'selection.json'))),
    codeSHA256:hash(await readFile(fileURLToPath(import.meta.url))),priorInspectionSHA256:hash(await readFile(join(here,'results/2026-12-02-preview-attention-inspection.json'))),
    fixtureFeatureSHA256:hash(await readFile(join(ctx.directory,'geometry-probe-features.json.gz'))),winner:selection.winner,
    note:'Diagnostic examples selected and inspected before this study. Counts are not relevance accuracy. Direction counts use the core pair that won under the old symmetric score. Family nominees and thresholds are frozen on development; the three explicitly labeled .5 directional variants are diagnostic only. No setting is selected from these examples or fixtures.',
    directions,recipes,changes,cases,geometry,fixtureRows:rows,fixtureStats:probe.stats};
const destination=join(here,'results/2026-12-02-refined-attention-inspection.json');await writeJSON(destination,result);
const display=n=>n===selection.winner?'Frozen nominee ('+n+')':n.startsWith('r')&&recipes[n]?.family?
    recipes[n].family+' ('+n+')':n;
const cell=value=>String(value).replaceAll('|','\\|').replaceAll('\n',' ');
const names=[...new Set(['current',selection.winner,...Object.values(selection.nominees),'forward-at-.5','reverse-at-.5','maximum-at-.5'])];
const lines=['# Inspecting refined attention decisions','',result.note,'',
    'Directions are core queries reading context (forward), and context queries reading core (reverse). Both directions come from the same forward pass.','',
    '## Original removed units','', '| Position | Both below .5 | Reverse only reaches .5 | Forward only reaches .5 |', '|---|---:|---:|---:|'];
for(const [p,c] of Object.entries(directions))if(Object.keys(c).length)lines.push(`| ${p} | ${c['both-below']??0} | ${c['reverse-only']??0} | ${c['forward-only']??0} |`);
lines.push('','## Changes on the 35 inspected previews','','| Recipe | Previously removed units restored / 87 | Previously kept units removed / 201 | Guarded previews |','|---|---:|---:|---:|');
for(const n of names){const c=changes[n];lines.push(`| ${display(n)} | ${c.restored} | ${c.newlyRemoved} | ${c.guardedPreviews} |`);}
lines.push('','Restoration is descriptive: some original removals were sensible. Guard restoration is separate from the scoring effect. Retrieval outcomes, not these counts, decide whether the change is useful.','',
    '## Specific decisions','','| Example | Old score | Frozen score | Frozen decision |','|---|---:|---:|---|');
for(const [source,coreIndex,pattern,label] of [
    ['go',172,/significant change/,'Go contribution procedure'],
    ['vue',25,/Composition API/,'Vue Composition API explanation'],
    ['happy-hunter-skillful-fisher',52,/usually red face/,'Tai appearance evidence'],
    ['1910.12477',24,/70.45/,'QA method evaluation result'],
    ['qmsum-test-13',73,/given priority/,'GCSE resit explanation'],
    ['qmsum-test-13',73,/^Good morning/,'Greeting'],
    ['pandoc',24,/^-V geometry:margin=1in/,'Pandoc one-inch-margin command']]) {
    const c=cases.find(c=>c.source===source&&c.coreIndex===coreIndex),u=c?.units.find(u=>pattern.test(u.text));assert.ok(u,label);
    const d=u.decisions[selection.winner];lines.push(`| ${label} | ${u.originalScore.toFixed(3)} | ${d.score.toFixed(3)} | ${d.kept?'keep':'remove'} |`);
}
lines.push('','The new score restores substantive material in several earlier failures, but also retains the greeting. The Pandoc command still fails under the fragment “Or”; the weak-anchor guard restores it. Repairing selected examples does not establish corpus-wide retrieval improvement.','',
    '## Former drop-all previews under the frozen nominee','','| Source / core | Core tokens | Retained context units / total | Guard applied |','|---|---:|---:|---|');
for(const c of cases.filter(c=>c.originalOutcome==='none'))lines.push(`| ${cell(c.source)} / ${c.coreIndex} | ${c.coreTokens} | ${c.units.filter(u=>u.decisions[selection.winner].kept).length} / ${c.units.length} | ${c.units.some(u=>u.decisions[selection.winner].guarded)} |`);
lines.push('','## Controlled position probe with a 512-position ceiling','','| Recipe | Adjacent relevant / distractors kept | Separated relevant / distractors kept | Near distractor beats far relevant |','|---|---:|---:|---:|');
for(const n of names){const g=geometry.find(g=>g.name===n&&g.target===512),a=g.placements.adjacent,s=g.placements.separated;lines.push(`| ${display(n)} | ${a.relevantKept} / ${a.distractorsKept} | ${s.relevantKept} / ${s.distractorsKept} | ${g.nearDistractorAboveFarRelevant} / ${g.fixtures} |`);}
lines.push('','Each count is out of twelve relation fixtures. Distractors lack the targeted relation; some remain topically related. These are not corpus relevance labels. Placement comparisons preserve core position, total length and text units. Raw score ordering is shown even when a guard overrides the keep/drop decision.','',
    `This additional probe used ${probe.stats.calls} model forwards, ${probe.stats.modelSeconds.toFixed(2)} seconds inside the model, and no embedding calls. Original scores reproduced within ${probe.stats.maximumCachedAttentionError.toExponential(2)}.`,
    '','[Full traces](2026-12-02-refined-attention-inspection.json) include both directions, every changed sentence, all frozen recipe decisions and fixtures at 128/256/512. [Retrieval study](2026-12-02-attention-refine.md) reports the actual benchmark.','');
await writeFile(destination.replace(/\.json$/,'.md'),lines.join('\n'));
console.log(JSON.stringify({directions,changes,fixtureStats:probe.stats},null,2));console.log('Saved',destination);
