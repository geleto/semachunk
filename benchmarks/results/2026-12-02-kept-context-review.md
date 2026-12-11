# Unnecessary text retained in keep-all windows

There are clear missed opportunities, especially conversational filler and repetition. High attention is not a test of whether text contributes useful new information. Many other keep-all cases are reasonable, and some obvious noise is protected inside the core.

## Scope and method

Four eligible keep-all previews per domain. Up to two <=256 WordPieces, then fill with longer windows. Seeded hash order, preferring distinct sources within each domain. A previously discussed greeting example is added separately. This balanced diagnostic sample is not a random sample weighted by corpus frequency, and qualitative judgments are not retrieval validation.

Only the 877 eligible previews where the frozen scorer kept every context unit form the audit population. Selector-overflow and no-context fallbacks are excluded. Reconstructed source text, citations, input hashes and every sampled keep decision match the frozen run. The audit uses cached features and performs no model or embedding calls. Sampling used metadata and seeded hashes, without source text or retrieval outcomes. The qualitative review was not blinded: source questions and evidence overlaps were available in the audit inputs.

Reviewed all 142 context units in the 28 sampled previews, plus the 22 units in the separately identified Welsh-baccalaureate example. Judgments distinguish expendable filler/redundancy from substantive material that merely concerns another topic.

## Recoverable space in the reviewed examples

The manual review proposes deletions in **8/28** sampled previews (14 context units). Rendering those deletions while preserving the core frees **195 model WordPieces**: 6.01% of sampled context WordPieces, or 1.84% of total sampled input positions. These are diagnostic sample figures, not estimates for all 877 windows.
There are 17 sampled windows with at least 448 positions filled; 7 have proposed deletions. 2 sampled previews come from sources with no questions in this benchmark, so absence of an evidence overlap is especially weak reassurance there.

| Source / core | Proposed units | Before → after WordPieces | Space freed | Why |
|---|---:|---:|---:|---|
| vue / 29 | 1 | 205 → 202 | 3 | rhetorical-restatement |
| FOOTLOCKER_2022_8K_dated_2022-08-19 / 131 | 1 | 507 → 491 | 16 | exact-duplicate |
| Filling Out the FAFSA® Form \| Federal Student Aid#1_0 / 35 | 1 | 452 → 437 | 15 | redundant-lead-in |
| Family Group Life Insurance (FSGLI) \| Veterans Affairs#1_0 / 13 | 1 | 501 → 491 | 10 | redundant-fact |
| qmsum-train-124 / 85 | 1 | 512 → 494 | 18 | generic-transition |
| qmsum-val-11 / 102 | 1 | 491 → 484 | 7 | conversational-prompt |
| qmsum-val-0 / 167 | 2 | 487 → 476 | 11 | unrelated-turn-management, conversational-prompt |
| qmsum-test-0 / 70 | 6 | 498 → 383 | 115 | courtesy, turn-management, acknowledgment, redundant-question, clarification-preface |
| qmsum-test-13 / 73 (targeted) | 9 | 511 → 457 | 54 | turn-management, courtesy, acknowledgment |

WordPieces are counted by retokenizing the actual rendered preview, including its two special tokens. The core remains verbatim, and original source citations are preserved. These masks were not re-embedded or evaluated for retrieval; rankings can change even when factual content is preserved.

## Why a higher threshold does not solve these examples

| Kept context | Score | Core reads context | Context reads core |
|---|---:|---:|---:|
| PhD F: I 'm signing off . | 4.633 | 4.633 | 3.694 |
| Everybody wins. | 1.811 | 1.811 | 0.660 |
| Foot Locker, Inc. 330 West 34th Street, New York, NY 10001 | 1.030 | 0.908 | 1.030 |
| Good morning. | 2.115 | 0.837 | 2.115 |
| We've given priority to GCSE resits rather than doing the Welsh bac at present. | 0.760 | 0.410 | 0.760 |
| So, at levels 1 and 2, there are fewer and fewer doing 1 and 2 in the baccalaureate because they're resitting their GCSEs, and there is much more use  | 0.664 | 0.235 | 0.664 |

The greeting has higher attention in both directions than either GCSE explanation, including every core-unit pairing. For the current last-three-layer pool, no nonnegative mixture of forward, reverse and maximum scores can discard the greeting while keeping those explanations using one keep-above threshold. Multiplying all scores in the window by a common length factor cannot change that ordering. Different features, finer units or a usefulness/redundancy decision are needed.

## Evidence labels and attribution

0 proposed units in the stratified sample and 2 in the targeted example overlap annotated evidence. The targeted overlaps are a chair acknowledgment and thanks inside the broad evidence for the question about Dafydd Evans and Nick Brazil. The literal-coverage grader counts their characters; this can penalize semantic compression even when the factual explanation remains. This observation does not establish that earlier benchmark losses were harmless.
If every overlapping unit is protected, the targeted example still frees **43 WordPieces**, compared with 54 under the full manual proposal. Neither figure is a retrieval guarantee: changing the embedding can alter ranking.
Speaker attribution is also information. The targeted mask retains the Janet and Nick units that identify speakers, despite their courtesy/turn-management wording. In the story sample, the apparently generic sentence “Parting is always sad” is retained because the protected core starts “So it was now.”

## Noise outside the current pruning policy

- Preparing for College | Federal Student Aid#1_0 / 15: web-interface-artifact, 1 occurrence(s), a hypothetical 2 WordPiece reduction inside the core. UI chrome is part of the protected core, not a context candidate. Nothing in the core was actually removed.
- qmsum-train-124 / 85: courtesy, 1 occurrence(s), a hypothetical 15 WordPiece reduction inside the core. A greeting occurs inside the protected core. Nothing in the core was actually removed.
- qmsum-train-124 / 85: courtesy, 1 occurrence(s), a hypothetical 21 WordPiece reduction inside the core. Ceremonial thanks occur inside the protected core. Nothing in the core was actually removed.
- qmsum-val-0 / 167: transcription-annotation, 18 occurrence(s), a hypothetical 105 WordPiece reduction inside the core. Transcription markup consumes model tokens inside the protected core; ordinary verbal disfluencies are additional, uncounted opportunities. Nothing in the core was actually removed.

## Cases where keeping context is reasonable

- Go contribution instructions, Ruff/Black compatibility exceptions and the Prettier example directly explain their cores.
- FAFSA geographic and privacy-suppression caveats explain why a total cannot be computed by simple addition.
- A financial table has its header in the core and numbers in context. The numbers must remain.
- Dataset definitions and splits complement a core about evaluation metrics. Narrative events and qualifications can supply answers even when they are not necessary to interpret the core.
- The paper core “859).” is a citation fragment; its surrounding abstract supplies its meaning. Caption labels split into “Fig.” and separate numbers are another segmentation concern.

## Implications for the next experiment

The clarified goal is to maximize useful space recovered under a retrieval-quality constraint, then test what refill adds. The previous retrieval-first selection and less-pruning tie-break did not optimize that objective. Retention should not become a quota: some windows may properly keep everything.
A conservative duplicate/filler pass is a useful separate baseline. Preserve attribution, code/table units and dependencies across the core boundary. Measure actual freed model tokens and quality after refill. Keep strict citation coverage reported, and separately audit answer preservation where reference spans include filler; do not silently relabel evidence to favor compression.
Do not infer that all off-anchor content is irrelevant, that these manual masks generalize, or that a higher raw-attention threshold will recover the identified space safely.

## Per-case review

| Source / core | Review |
|---|---|
| fed / 91 | Keep: the context finishes the preceding attendee list. Names and roles are substantive metadata; no clear disposable context unit. |
| fed-2022 / 65 | Keep conservatively: the preceding policy-response statement is general but meaningful. Its relation to economic conditions is real; generic wording alone is not a safe deletion rule. |
| psf-2012 / 18 | Keep conservatively: the minutes' author attribution is a unique fact, even if low priority for many questions. |
| fed / 99 | Keep: authorization heading, effective date, definitions and approval conditions belong together. Isolated letter/roman-number units reveal segmentation problems, not proof that the linked conditions are irrelevant. |
| go / 172 | Keep: procedure for discussing changes and the contribution guide directly support the core question. |
| vue / 29 | A rhetorical summary adds no information beyond the core's explanation; retain the actual API and TypeScript trade-offs. |
| ruff / 45 | Keep: compatibility, configuration and exceptions explain a core consisting largely of Yes. Treating only the first answer sentence as useful would discard meaningful qualifications. |
| prettier / 38 | Keep conservatively: the example and operational instructions support the rule. The final preference/limitation sentence is low priority but is a distinct statement; not counted as a clear deletion. |
| momotaro-story-of-son-of-peach / 28 | Keep: preparations and the dog's response are meaningful narrative context. Parting is always sad looks expendable, but the protected core begins So it was now, which refers back to it. |
| the-flower-queens-daughter / 18 | Earlier mare/reward events are less directly related to the seasonal marriage condition, but contain real story facts and the causal lead-up. They are candidates for core-focused compression, not clearly information-free text. |
| goblin-huckster / 14 | Keep conservatively: the maxim is satirical narrative commentary; the concluding sentence continues the goblin's response. Neither is confidently disposable merely because no sampled question cites it. |
| youth-who-wanted-to-win-daughter-of-mother-in-corner / 14 | Keep: the rat's greeting and its attribution continue the encounter in the core. Narrative dialogue should not inherit a blanket meeting-greeting deletion rule. |
| PEPSICO_2023Q1_EARNINGS / 70 | Keep conservatively: event details and contact information can be useful for the announced webcast. The isolated word Further is segmentation damage; deleting it alone would not address a substantive relevance issue. |
| JOHNSON_JOHNSON_2022Q4_EARNINGS / 156 | Keep: the protected core contains mostly table headers; the context contains the actual numbers. Discarding it would leave labels without data. |
| FOOTLOCKER_2022_8K_dated_2022-08-19 / 131 | Remove the exact address duplication. The preceding biography/company profile is off-anchor relative to the disclaimer but contains distinct facts; do not count all of it as safe savings. |
| letter83 / 95 | Keep conservatively: readership mobility and the new publisher are relevant newspaper-business facts, even if peripheral to the core's discussion of news and advertising mix. |
| Questions and Answers About FAFSA® Completion Data \| Federal Student Aid#1_0 / 27 | Keep: the geographic and suppression caveats explain why the core says totals cannot simply be added. They supply different reasons and examples. |
| Preparing for College \| Federal Student Aid#1_0 / 15 | Keep the relevant career-advice context. The obvious share-link UI artifact is inside the protected core and is outside the current pruning policy. |
| Filling Out the FAFSA® Form \| Federal Student Aid#1_0 / 35 | The rhetorical money lead-in repeats the immediately following explicit free-application warning. Keep the useful record-handling and anti-scam instructions. |
| Family Group Life Insurance (FSGLI) \| Veterans Affairs#1_0 / 13 | Keep premiums, change procedures and extended-coverage conditions. One sentence repeats the age limit already supplied earlier in the same retained context. |
| 1908.09283 / 53 | Keep conservatively: figure/table captions identify distinct material. Detached Fig and number units should be grouped with their captions rather than dropped as if they were independent sentences. |
| 1605.06083 / 20 | Keep: the core is the citation fragment 859). Context supplies the entire meaning. This anchor cannot support an independent judgment of relevance. |
| 1910.06036 / 49 | Keep: dataset identity, sizes, splits and filtering complement evaluation metrics. A dataset sentence is explicitly cited by a benchmark question. |
| 1809.03680 / 39 | Keep: the inference example and complications continue the HMM explanation. Their adjacency is useful, not evidence of noise. |
| qmsum-train-124 / 85 | The preceding vague transition adds no specific information. More substantial ceremonial thanks occur inside the protected core and cannot be pruned here. |
| qmsum-val-11 / 102 | The short rhetorical prompt adds no specified concern; the core already contains the substantive fairness question and response. Preserve the later statement about legislative flexibility. |
| qmsum-val-0 / 167 | The sign-off and trailing comprehension prompt are unnecessary for the acoustics explanation. Most filler is inside the protected core, including transcription annotation markers; retain the actual explanation of reflected sound. |
| qmsum-test-0 / 70 | The prelude contains welcome/turn-taking/thanks, a repeated version of the protected question and a clarification preface. The core retains the question, speaker labels and substantive explanation; retain the later argument about evolving social norms. |
| qmsum-test-13 / 73 | Targeted example, excluded from sample-rate estimates. Delete courtesy and chair transitions, retaining substantive qualification/funding points and the GCSE explanation. Preserve the Janet and Nick turns that supply speaker attribution, even though they contain filler. |

[Full audit](2026-12-02-kept-context-review.json) contains the original and proposed text, source spans, scores, rationales, token counts and evidence-overlap diagnostics. [Unmodified sampled inputs](2026-12-02-kept-context-cases.json) preserve the extraction.

```powershell
node benchmarks/inspect-kept-context.mjs
node benchmarks/report-kept-context.mjs
```
