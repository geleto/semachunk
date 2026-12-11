// Quantify the reviewed deletion candidates without reranking or refilling.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {context,here,readJSON,readGzip,writeJSON,hash} from './attention-refine-common.mjs';
import {openTokenizer} from './encoder.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';
import {retainedView} from './preview-prune-geometry.mjs';
import {sliceView,sourceSpans,covers} from '../src/citations.js';

const ctx=await context(),sourcePath=join(here,'results/2026-12-02-kept-context-cases.json');
const reviewPath=join(here,'kept-context-review.json'),input=await readJSON(sourcePath),review=await readJSON(reviewPath);
assert.equal(input.run,ctx.fingerprint);assert.equal(review.run,ctx.fingerprint);
const tokenizer=openTokenizer(),selector=await selectorTokenizer(ctx.protocol),cases=[];
const key=c=>JSON.stringify([c.source,c.coreIndex]);
const reviews=new Map(review.cases.map(c=>[key(c),c]));assert.equal(reviews.size,input.cases.length);
try {
    for(const c of input.cases) {
        const judgment=reviews.get(key(c));assert.ok(judgment);assert.ok(judgment.assessment);
        const removed=judgment.remove.map(r=>{const u=c.units.find(u=>u.key===r.key);assert.ok(u,r.key);return {...u,...r};});
        assert.equal(new Set(removed.map(u=>u.key)).size,removed.length);
        for(const k of [...(judgment.offAnchor??[]),...(judgment.boundarySensitive??[])])assert.ok(c.units.some(u=>u.key===k));
        for(const u of c.units)assert.ok(u.end<=c.coreRange.start||u.start>=c.coreRange.end);
        const view={text:c.text,citations:c.citations,sourceId:c.source};
        const core=sliceView(view,c.coreRange.start,c.coreRange.end);assert.equal(core.text,c.core);
        const p={view,core,coreRange:c.coreRange,units:c.units.map(u=>({...u,outside:true}))};
        function mask(units) {
            const drop=new Set(units.map(u=>u.key));
            const pruned=retainedView(p,new Set(c.units.filter(u=>!drop.has(u.key)).map(u=>u.key)),tokenizer.countTokens);
            assert.ok(covers(sourceSpans(pruned),sourceSpans(core)));
            const afterWordPieces=selector.encode(pruned.text).length+2,afterTokens=tokenizer.countTokens(pruned.text);
            assert.ok(afterWordPieces<=c.selectorTokens);
            return {removed:[...drop],text:pruned.text,raw:sourceSpans(pruned),tokens:afterTokens,selectorTokens:afterWordPieces,
                freedWordPieces:c.selectorTokens-afterWordPieces,freedTokens:c.tokens-afterTokens,
                beforeSpare:512-c.selectorTokens,afterSpare:512-afterWordPieces};
        }
        const proposed=mask(removed),noEvidenceOverlap=mask(removed.filter(u=>!u.evidenceQuestions.length));
        const protectedNoise=(judgment.protectedNoise??[]).map(n=>{
            const pattern=n.literal?null:new RegExp(n.pattern,'gu');
            const matches=n.literal?(c.core.includes(n.literal)?[n.literal]:[]):[...c.core.matchAll(pattern)].map(x=>x[0]);
            assert.ok(matches.length);
            const hypothetical=n.literal?c.core.replace(n.literal,''):c.core.replace(new RegExp(n.pattern,'gu'),'');
            return {...n,occurrences:matches.length,
                hypotheticalCoreWordPiecesFreed:selector.encode(c.core).length-selector.encode(hypothetical).length,
                applied:false};
        });
        cases.push({...c,judgment,removed,proposed,noEvidenceOverlap,protectedNoise});
    }
    const selected=cases.filter(c=>c.selection==='stratified'),targeted=cases.filter(c=>c.selection!=='stratified');
    assert.equal(selected.length,28);assert.equal(targeted.length,1);
    function summary(xs) {
        const sum=fn=>xs.reduce((s,c)=>s+fn(c),0);
        const before=sum(c=>c.selectorTokens),context=sum(c=>c.units.reduce((s,u)=>s+u.wordPieces,0));
        const freed=sum(c=>c.proposed.freedWordPieces);
        return {previews:xs.length,previewsWithCandidates:xs.filter(c=>c.removed.length).length,
            contextUnits:sum(c=>c.units.length),proposedUnits:sum(c=>c.removed.length),
            beforeWordPieces:before,contextWordPieces:context,freedWordPieces:freed,
            fullWindowFraction:freed/before,contextFraction:freed/context,
            nearFullPreviews:xs.filter(c=>c.selectorTokens>=448).length,
            nearFullWithCandidates:xs.filter(c=>c.selectorTokens>=448&&c.removed.length).length,
            unitsOverlappingEvidence:sum(c=>c.removed.filter(u=>u.evidenceQuestions.length).length),
            sourceQuestions:sum(c=>c.questions.length),previewsWithoutSourceQuestions:xs.filter(c=>!c.questions.length).length,
            noEvidenceOverlapFreedWordPieces:sum(c=>c.noEvidenceOverlap.freedWordPieces)};
    }
    // Check the stronger claim: for every answer/core pair, a greeting/core pair
    // dominates BOTH directions. Any nonnegative f/r/max mixture then preserves
    // the wrong utility ordering, even after maximizing across core units.
    const features=await readGzip(join(ctx.directory,'features-confirmation.json.gz'));
    const f=features.rows.find(r=>r.source==='qmsum-test-13'&&r.coreIndex===73);assert.ok(f);
    const directions=k=>f.units.find(u=>u.key===k).pairs.map(p=>({core:p.coreKey,
        forward:p.raw.slice(3).reduce((s,r)=>s+r[0],0)/3,reverse:p.raw.slice(3).reduce((s,r)=>s+r[1],0)/3}));
    const greeting=directions('s10');
    const dominance=['s19','s20'].map(k=>({greeting:'s10',substantive:k,greetingPairs:greeting,substantivePairs:directions(k),
        dominated:directions(k).every(a=>greeting.some(b=>b.forward>a.forward&&b.reverse>a.reverse))}));
    assert.ok(dominance.every(d=>d.dominated));
    const aggregate={sample:summary(selected),targeted:summary(targeted)},byDomain=Object.fromEntries(
        [...new Set(selected.map(c=>c.domain))].sort().map(d=>[d,summary(selected.filter(c=>c.domain===d))]));
    const result={date:'2026-12-02',run:ctx.fingerprint,note:input.note,
        interpretation:'These are manual deletion candidates, not a deployable selector or a measured no-loss compression result. Sampling used metadata and seeded hashes, without source text or retrieval outcomes. The qualitative review was not blinded: questions and evidence overlaps were available in the audit inputs. Evidence-overlap diagnostics are reported separately. No embeddings, ranking or refill were run.',
        originalKeepAll:877,recipe:input.recipe,aggregate,byDomain,dominance,cases,
        hashes:{inputs:hash(await readFile(sourcePath)),review:hash(await readFile(reviewPath)),code:hash(await readFile(fileURLToPath(import.meta.url))),
            sample:input.sampleSHA256,selection:input.selectionSHA256,features:hash(await readFile(join(ctx.directory,'features-confirmation.json.gz')))},
        modelCalls:0,embeddingCalls:0};
    const destination=join(here,'results/2026-12-02-kept-context-review.json');await writeJSON(destination,result);
    const s=aggregate.sample,t=aggregate.targeted,pct=x=>(100*x).toFixed(2)+'%',esc=x=>String(x).replaceAll('|','\\|').replaceAll('\n',' ');
    const lines=['# Unnecessary text retained in keep-all windows','',
        'There are clear missed opportunities, especially conversational filler and repetition. High attention is not a test of whether text contributes useful new information. Many other keep-all cases are reasonable, and some obvious noise is protected inside the core.','',
        '## Scope and method','',input.note,'',
        'Only the 877 eligible previews where the frozen scorer kept every context unit form the audit population. Selector-overflow and no-context fallbacks are excluded. Reconstructed source text, citations, input hashes and every sampled keep decision match the frozen run. The audit uses cached features and performs no model or embedding calls. Sampling used metadata and seeded hashes, without source text or retrieval outcomes. The qualitative review was not blinded: source questions and evidence overlaps were available in the audit inputs.','',
        `Reviewed all ${s.contextUnits} context units in the 28 sampled previews, plus the ${t.contextUnits} units in the separately identified Welsh-baccalaureate example. Judgments distinguish expendable filler/redundancy from substantive material that merely concerns another topic.`,
        '', '## Recoverable space in the reviewed examples','',
        `The manual review proposes deletions in **${s.previewsWithCandidates}/28** sampled previews (${s.proposedUnits} context units). Rendering those deletions while preserving the core frees **${s.freedWordPieces} model WordPieces**: ${pct(s.contextFraction)} of sampled context WordPieces, or ${pct(s.fullWindowFraction)} of total sampled input positions. These are diagnostic sample figures, not estimates for all 877 windows.`,
        `There are ${s.nearFullPreviews} sampled windows with at least 448 positions filled; ${s.nearFullWithCandidates} have proposed deletions. ${s.previewsWithoutSourceQuestions} sampled previews come from sources with no questions in this benchmark, so absence of an evidence overlap is especially weak reassurance there.`,
        '', '| Source / core | Proposed units | Before → after WordPieces | Space freed | Why |','|---|---:|---:|---:|---|'];
    for(const c of cases.filter(c=>c.removed.length))lines.push(`| ${esc(c.source)} / ${c.coreIndex}${c.selection!=='stratified'?' (targeted)':''} | ${c.removed.length} | ${c.selectorTokens} → ${c.proposed.selectorTokens} | ${c.proposed.freedWordPieces} | ${[...new Set(c.removed.map(u=>u.category))].join(', ')} |`);
    lines.push('','WordPieces are counted by retokenizing the actual rendered preview, including its two special tokens. The core remains verbatim, and original source citations are preserved. These masks were not re-embedded or evaluated for retrieval; rankings can change even when factual content is preserved.','',
        '## Why a higher threshold does not solve these examples','',
        '| Kept context | Score | Core reads context | Context reads core |','|---|---:|---:|---:|');
    for(const [source,index,k] of [['qmsum-val-0',167,'s0'],['vue',29,'s4'],['FOOTLOCKER_2022_8K_dated_2022-08-19',131,'s6'],
        ['qmsum-test-13',73,'s10'],['qmsum-test-13',73,'s19'],['qmsum-test-13',73,'s20']]) {
        const c=cases.find(c=>c.source===source&&c.coreIndex===index),u=c.units.find(u=>u.key===k);
        lines.push(`| ${esc(u.text).slice(0,150)} | ${u.selectedScore.toFixed(3)} | ${u.strongestPair.forward.toFixed(3)} | ${u.strongestPair.reverse.toFixed(3)} |`);
    }
    lines.push('','The greeting has higher attention in both directions than either GCSE explanation, including every core-unit pairing. For the current last-three-layer pool, no nonnegative mixture of forward, reverse and maximum scores can discard the greeting while keeping those explanations using one keep-above threshold. Multiplying all scores in the window by a common length factor cannot change that ordering. Different features, finer units or a usefulness/redundancy decision are needed.','',
        '## Evidence labels and attribution','',
        `${s.unitsOverlappingEvidence} proposed units in the stratified sample and ${t.unitsOverlappingEvidence} in the targeted example overlap annotated evidence. The targeted overlaps are a chair acknowledgment and thanks inside the broad evidence for the question about Dafydd Evans and Nick Brazil. The literal-coverage grader counts their characters; this can penalize semantic compression even when the factual explanation remains. This observation does not establish that earlier benchmark losses were harmless.`,
        `If every overlapping unit is protected, the targeted example still frees **${t.noEvidenceOverlapFreedWordPieces} WordPieces**, compared with ${t.freedWordPieces} under the full manual proposal. Neither figure is a retrieval guarantee: changing the embedding can alter ranking.`,
        'Speaker attribution is also information. The targeted mask retains the Janet and Nick units that identify speakers, despite their courtesy/turn-management wording. In the story sample, the apparently generic sentence “Parting is always sad” is retained because the protected core starts “So it was now.”','',
        '## Noise outside the current pruning policy','');
    for(const c of cases.filter(c=>c.protectedNoise.length))for(const n of c.protectedNoise)
        lines.push(`- ${c.source} / ${c.coreIndex}: ${n.category}, ${n.occurrences} occurrence(s), a hypothetical ${n.hypotheticalCoreWordPiecesFreed} WordPiece reduction inside the core. ${n.reason} Nothing in the core was actually removed.`);
    lines.push('','## Cases where keeping context is reasonable','',
        '- Go contribution instructions, Ruff/Black compatibility exceptions and the Prettier example directly explain their cores.',
        '- FAFSA geographic and privacy-suppression caveats explain why a total cannot be computed by simple addition.',
        '- A financial table has its header in the core and numbers in context. The numbers must remain.',
        '- Dataset definitions and splits complement a core about evaluation metrics. Narrative events and qualifications can supply answers even when they are not necessary to interpret the core.',
        '- The paper core “859).” is a citation fragment; its surrounding abstract supplies its meaning. Caption labels split into “Fig.” and separate numbers are another segmentation concern.','',
        '## Implications for the next experiment','',
        'The clarified goal is to maximize useful space recovered under a retrieval-quality constraint, then test what refill adds. The previous retrieval-first selection and less-pruning tie-break did not optimize that objective. Retention should not become a quota: some windows may properly keep everything.',
        'A conservative duplicate/filler pass is a useful separate baseline. Preserve attribution, code/table units and dependencies across the core boundary. Measure actual freed model tokens and quality after refill. Keep strict citation coverage reported, and separately audit answer preservation where reference spans include filler; do not silently relabel evidence to favor compression.',
        'Do not infer that all off-anchor content is irrelevant, that these manual masks generalize, or that a higher raw-attention threshold will recover the identified space safely.','',
        '## Per-case review','', '| Source / core | Review |','|---|---|');
    for(const c of cases)lines.push(`| ${esc(c.source)} / ${c.coreIndex} | ${esc(c.judgment.assessment)} |`);
    lines.push('','[Full audit](2026-12-02-kept-context-review.json) contains the original and proposed text, source spans, scores, rationales, token counts and evidence-overlap diagnostics. [Unmodified sampled inputs](2026-12-02-kept-context-cases.json) preserve the extraction.','',
        '```powershell','node benchmarks/inspect-kept-context.mjs','node benchmarks/report-kept-context.mjs','```','');
    await writeFile(destination.replace(/\.json$/,'.md'),lines.join('\n'));
    console.log(JSON.stringify({aggregate,byDomain,dominance:dominance.map(({greetingPairs,substantivePairs,...d})=>d)},null,2));
    console.log('Saved',destination);
}finally{tokenizer.close();}
