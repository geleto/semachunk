# Sentence deletion in semantic-anchored passages

Keep the full semantic-anchored passage for the window-only index. One validation configuration met all four coverage bounds. It freed **1.67% of removable context**, entirely after the core, and required a complete MiniLM re-encoding per candidate. The more aggressive masking threshold freed **33.43%** and lowered reranked top-five evidence coverage from **91.09% to 88.86%**. These are outcomes of per-sentence score thresholds. Each anchor could keep all, some or none of its context.

## Validation at the conservative thresholds

The four reused validation folds contain 2,126 questions, 4,232 semantic anchors and 4,125 distinct unpruned passages. In the 1,102 eligible anchors, 10,295 whole context units contained 210,999 removable WordPieces. Another 1,270 anchors exceeded MiniLM's window and 1,860 had no removable context. Each method below uses its own frozen score threshold at the development level closest to 2% removal. The realized validation removal varies by method. [All-anchor results, including per-fold scores and paired intervals](2026-12-02-sentence-deletion-all-anchors.json)

| Method | Removable context freed | Dense complete@1 | Dense complete@5 | Reranked complete@1 | Reranked complete@5 |
|---|---:|---:|---:|---:|---:|
| Unpruned | 0.00% | 59.32% | 87.84% | 62.11% | 91.09% |
| Length | 1.45% | 59.36% | 87.18% | 62.17% | 89.58% |
| Total sentence attention | 1.94% | 58.43% | 87.66% | 61.99% | 91.00% |
| Final-layer update | 1.76% | 57.07% | 86.94% | 61.46% | 89.49% |
| Mask and re-encode | 2.33% | 58.60% | 87.83% | 61.32% | 91.17% |
| Delete and re-encode | 1.67% | 59.29% | 87.81% | 62.20% | 91.10% |

The original primary, total attention at 0.005, kept all context in 802 windows and removed some in 300. Its 4,097 freed pieces equal 0.225% of all anchor text. Dense first-hit coverage fell 0.89 percentage points, with a paired 95% interval of −2.04 to +0.15. This missed the −0.5-point lower-bound requirement. Its other three coverage comparisons met that margin.

**Physically deleting and re-encoding each sentence at a core-change threshold of 0.000647476 was the one conservative secondary to meet all four quality bounds.** It kept all context in 864 eligible anchors, removed some in 230, and removed every removable context unit in eight. All 3,530 freed pieces came after the core. The paired changes in percentage points were −0.028 [−0.068, +0.010] for dense first hit, −0.028 [−0.072, +0.009] for dense top five, +0.095 [−0.093, +0.483] for reranked first hit and +0.009 [−0.020, +0.041] for reranked top five.

This physical-deletion result buys 3.2 WordPieces per eligible anchor on average, or 14.8 in the 238 anchors it changed. It frees 0.194% of all anchor text. Distinct indexed passages increase from 4,125 to 4,144 as duplicate starting passages can diverge. Total embedding-token volume therefore increases from 1,711,471 to 1,717,153 despite the space freed inside individual windows. At the same calibration level, position-preserving masking removed 3,280 pieces before the core and 1,642 after it.

With structural candidates included, all four changes for conservative total attention fell within the margin. Dense coverage matched the baseline on every question, and the reranked top-five difference was −0.15 points [−0.493, 0.000]. For physical deletion the combined top-five scores matched the baseline in both modes. The primary decision uses the window-only index to measure how well the pruned text retrieves evidence on its own.

## Validation at higher removal

Preserving positions during each masked re-encoding had qualified at 39.55% removal on development. At the same 0.001657499 threshold on validation, it kept all removable context in **288** eligible anchors, removed some in **756**, and removed all in **58**. It freed 70,546 WordPieces, or 33.43% of removable context and 3.87% of all anchor text. The final index had 4,179 distinct passages using 1,664,536 embedding tokens. [Higher-removal measurements and paired comparisons](2026-12-02-sentence-deletion-higher-removal.json)

| Method | Removable context freed | Dense complete@1 | Dense complete@5 | Reranked complete@1 | Reranked complete@5 |
|---|---:|---:|---:|---:|---:|
| Unpruned | 0.00% | 59.32% | 87.84% | 62.11% | 91.09% |
| Length | 37.10% | 58.14% | 86.91% | 60.69% | 88.82% |
| Total sentence attention | 34.12% | 57.56% | 86.47% | 61.56% | 89.07% |
| Final-layer update | 35.90% | 56.39% | 85.84% | 60.21% | 88.38% |
| Mask and re-encode | 33.43% | 57.97% | 86.24% | 62.13% | 88.86% |
| Delete and re-encode | 32.45% | 58.94% | 86.83% | 62.93% | 90.03% |

For masking, dense top-five coverage fell 1.60 points [−2.74, −0.46] and reranked top-five coverage fell 2.23 points [−4.03, −0.61]. Mean top-five tokens returned by the reranker decreased from 1,951 to 1,879. With structural candidates included, the reranked top-five difference narrowed to −0.59 points [−1.14, −0.11]. Physical deletion had the smallest reranked top-five loss among the higher-removal methods, at −1.06 points [−1.91, −0.18]. Every method at this level missed the four-metric quality requirement.

| Validation fold | Questions | Context freed by masking | Unpruned reranked top five | Masked reranked top five |
|---|---:|---:|---:|---:|
| Confirmation | 807 | 23.54% | 89.24% | 87.24% |
| Fresh | 484 | 35.16% | 97.48% | 95.76% |
| Holdout | 468 | 32.64% | 84.21% | 82.20% |
| Replication | 367 | 43.58% | 86.03% | 81.64% |

Masking gained complete reranked top-five coverage on eight questions and lost it on 24. In all 24 losses the cited evidence still existed somewhere in the pruned index. In 19, one indexed passage still contained a complete accepted reference. In seven, enough of the original top-five passages survived verbatim to answer the question. These counts show how pruning can hurt ranking even when the evidence itself survives.

## What the threshold does

Each eligible passage has a protected semantic chunk and whole removable context units. Score each unit against the intact passage, then delete every unit below the chosen score threshold in one step. A tie keeps the unit. The reader sees the same text we embed for retrieval. The freed space stays empty in this experiment.

Each distinct final text uses its own 1,536-dimensional `text-embedding-3-small` vector. Existing exact-text vectors are reused. Query vectors, source documents, the canonical evidence grader and the default lexical reranker are held fixed.

The reader passage is built with its existing 512-token preview budget. The selector uses MiniLM's own tokenizer and requires the entire passage plus its two special tokens to fit in 512 WordPieces. Oversized passages and passages without eligible context pass through intact and participate in every retrieval score.

The initial run used the 166 eligible **distinct starting passages** on development. Five absolute thresholds on sentence attention produced the outcomes below. “Freed” is the decrease in actual MiniLM WordPieces after rendering, divided by the 34,779 removable context WordPieces. Each row uses one threshold across every passage.

| Attention threshold | Kept all context | Removed some | Removed all | WordPieces freed | Removable context freed |
|---:|---:|---:|---:|---:|---:|
| 0.0025 | 136 | 30 | 0 | 247 | 0.71% |
| 0.005 | 111 | 55 | 0 | 667 | 1.92% |
| 0.015 | 75 | 90 | 1 | 4,389 | 12.62% |
| 0.030 | 46 | 115 | 5 | 13,325 | 38.31% |
| 0.060 | 19 | 113 | 34 | 25,989 | 74.73% |

At 0.015, the passage about the old man and the suitors (`bamboo-cutter-moon-child`, core 36) kept both context sentences, scored 0.0821 and 0.0455. A story passage (`helge-hal-in-blue-hill`, core 17) removed the attribution “said she.” at 0.00347 and kept seven context units. The only passage to lose all context (`psf-2009`, core 27) had a single two-WordPiece unit, “A.”, scored 0.01316. These decisions illustrate how the threshold operates. A low score alone cannot establish that a piece of text is expendable.

## Why the order of deduplication matters

Two semantic cores can expand to the same starting passage. In the benchmark we inherited, the first such anchor represented them both. With unpruned retrieval this gives identical text and citations. With pruning, a sentence protected by the second core can be removed from the first anchor's passage.

In the development story about Finn, two cores expanded to the whole story. The first core assigned 0.00769 attention to the sentence saying the character ran back to town. At 0.015, that removed every indexed copy of the answer to “Where did St. Lawerence go after he knew the giant's name?” The sentence lay inside the second semantic core. A different failure occurred in the Welsh university funding question. Both passages containing the full reference still existed, but the reranked top five lost complete coverage.

The corrected benchmark protects each semantic core at its own anchor and deduplicates the finished passages. It restores 23 development anchors and 107 validation anchors. At 0.015, the restored second anchor preserves the Finn answer and both search modes retrieve it in the top five. Each original score threshold and the original primary method stay frozen. The evaluator checks that every core's full source spans remain in at least one searchable passage for every configuration. We identified the issue on development after seeing the first validation fold from the initial run. [Correction protocol](../sentence-deletion-anchors-protocol.json)

## How we scored a sentence

| Method | What the score measures |
|---|---|
| Length | The number of WordPieces in the context unit. This control measures what sentence length alone can explain. |
| Total sentence attention | For each core sentence, sum forward attention to the candidate's scored pieces, averaging over its core query pieces, all heads and the last three layers. Use the strongest core sentence. A threshold of 0.005 means a 0.5% share of attention. |
| Final-layer update | Remove the candidate's keys from the last layer, renormalize the attention weights and recompute the value-weighted output for the core. Measure the change relative to the size of the original projected output. This reuses one forward pass per passage. |
| Mask and re-encode | Hide the candidate's tokens from attention in all six layers, keeping every other token at its original position. Average the change in the final representation of the protected core's tokens, measured as one minus cosine similarity. |
| Delete and re-encode | Physically remove the candidate, render the text, and run all six layers again. Measure the same change on the corresponding core tokens. Deleting text before the core also changes its token positions. |

For the last two methods, the model scores one deletion at a time. The final text applies all below-threshold deletions together. This measures the effect of a single round of pruning. Deletions that overlap in meaning can interact.

Each method has its own score scale. For comparisons at similar volumes, we chose global thresholds for length and the three deletion methods that most closely reproduced the aggregate development WordPieces marked for removal at each attention threshold. We kept tied scores together. Actual space recovered can differ after rendering, and the same numeric thresholds can free a different amount on validation.

## Evaluation

We used 758 development questions to pick one threshold per method. We chose the most space that kept first-hit and top-five evidence coverage within 0.5 percentage points of the unpruned baseline in both dense and default-reranked search. A method that missed the margin at every threshold contributed its closest diagnostic result. Among qualifying model-based methods, differences within one percentage point of removable capacity favored the cheaper method. We froze one primary method, each method's chosen threshold, and a second comparison where every method used the primary's development removal level. [Experiment protocol](../sentence-deletion-protocol.json)

Validation uses four previously exercised folds. Strict complete@1 requires the first hit to contain all the cited evidence for an accepted reference answer. Complete@5 allows the union of the first five hits to contain that evidence. Scores weight the domains equally. For the primary to pass, all four paired 95% lower bounds against the unpruned window must exceed −0.5 percentage points, with positive space recovered. We use 2,000 source-cluster bootstrap samples within domains. The unchanged structural companion is evaluated separately. [Canonical grader](../structural-merge-budget.py)

## Initial development selection

The unpruned window retrieved all cited evidence in the top five on 70.95% of questions with dense search and 83.41% with default reranking. The table shows changes in those rates at two of the five development levels. Positive values are gains. The length control freed 1.62% and 12.97% at these levels because whole-number lengths create ties. The model-based methods freed 1.91–1.92% and 12.62–12.64%.

| Method | Dense top five at ~2% | Reranked top five at ~2% | Dense top five at ~13% | Reranked top five at ~13% |
|---|---:|---:|---:|---:|
| Length | −1.30 pp | −1.30 pp | −2.05 pp | −4.46 pp |
| Total sentence attention | +1.79 pp | 0.00 pp | +1.68 pp | −0.70 pp |
| Final-layer update | +1.76 pp | −0.67 pp | +0.43 pp | −1.95 pp |
| Mask and re-encode | 0.00 pp | 0.00 pp | −0.65 pp | −2.38 pp |
| Delete and re-encode | −0.03 pp | +0.03 pp | −0.13 pp | −1.92 pp |

Total attention at 0.005 qualified on all four development metrics. So did masking at 0.000189402 and physical deletion at 0.000647476. They recovered within four WordPieces of one another, so the simplicity rule selected total attention as primary. Every method exceeded the allowed reranked top-five loss at the three higher removal levels. The length control and the final-layer update exceeded the allowed loss even at their smallest tested thresholds. The numeric results include all 25 development configurations.

## Development with every anchor protected

The correction gives 186 eligible anchors and 40,030 removable WordPieces on development. Total attention at 0.005 freed 858 pieces (2.14%), kept all context in 122 anchors and removed some in 64. At 0.015 it freed 13.66%, with 80 anchors keeping all context, 105 removing some and one removing all. Reranked top-five coverage changed by 0.00 and −0.67 percentage points at those two thresholds.

The largest qualifying cut on the corrected grid came from **masking each candidate while preserving token positions**, at a mean core change threshold of 0.001657499. The comparison below uses the five methods at the same original development calibration level. Each threshold is held across all anchors.

| Method | Removable context freed | Dense first-hit change | Dense top-five change | Reranked first-hit change | Reranked top-five change |
|---|---:|---:|---:|---:|---:|
| Length | 38.73% | +2.25 pp | −0.29 pp | +3.00 pp | −2.51 pp |
| Total sentence attention | 39.77% | −1.82 pp | −0.83 pp | −0.42 pp | −3.19 pp |
| Final-layer update | 38.25% | +0.64 pp | −0.24 pp | +1.49 pp | −2.54 pp |
| Mask and re-encode | 39.55% | −0.11 pp | +2.76 pp | +0.41 pp | +0.49 pp |
| Delete and re-encode | 35.25% | +1.34 pp | +0.46 pp | +2.11 pp | −3.60 pp |

Masking's +0.49-point top-five development result combines two question-level gains and five losses. Equal weighting gives a small board-minutes domain as much influence as fiction. Board-minutes coverage rose 12.50 points, spoken coverage fell 8.70 and fiction fell 0.37. Before inspecting corrected validation, we froze the masking threshold as a secondary test and replayed the other four methods at this higher removal level.

In the previously inspected Welsh education meeting, the 0.005 total-attention threshold removes “Good morning.” (0.00328) and keeps the explanation about giving priority to GCSE resits (0.02219). The higher-removal masking rule keeps the greeting, whose removal changes the core by 0.00202, and drops the GCSE explanation, whose removal changes the core by 0.00113. Both methods keep the following explanation about baccalaureate participation. This is one example where influence on the core and usefulness to a reader give different orderings. [Sentence-level measurements](2026-12-02-redundant-attention.md)

The earlier stratified review of 28 keep-all windows marked 14 of 142 context units as plausible deletions. The conservative attention rule removed one of those 14 and six of the 128 the reviewer would keep. The higher masking threshold removed eight of the 14 and 49 of the 128. The sampling procedure limits these counts to the previously inspected keep-all cases. [Manual review](2026-12-02-kept-context-review.md)

The follow-up tests five additional physical-deletion thresholds between 0.000647476 and 0.002136970 and reports both endpoints. It also compares the speed, retrieval scores and candidate ordering of the final-layer update with full physical deletion. [Intermediate threshold results](2026-12-02-physical-deletion-thresholds.md)

## Scoring cost

Across development and validation there were 1,288 distinct eligible anchor inputs and 12,267 candidate units. Testing both full deletion methods requires two counterfactual encodings per candidate. Using masking alone would require one intact pass per eligible anchor plus one masked pass per candidate. On validation the median was 6.5 candidates per eligible anchor and the 90th percentile was 21. Total sentence attention and the final-layer update each use one intact pass per anchor.

The initial CPU worker processed 23,007 encodings and 10.60 million input WordPieces in 87.3 minutes, about 2,024 WordPieces per second including local scoring and cache writes. Other benchmark work shared the machine. This timing covers the initial distinct starting passages and both full deletion methods together. [Single-method warm CPU timings](2026-12-02-redundant-attention.md)

The full study used 4,815 new retrieval embedding inputs and 1,766,303 provider tokens over 31 requests, including the drift audit. Its minimum fresh-versus-cached cosine was 0.999985. The four deletion scores on the 29 previously inspected cases reproduced their earlier measurements within 0.00000030. The unpruned rankings matched their frozen passages and scores in each fold. All 82,765 recorded anchor decisions across the corrected development and validation configurations were checked against the numeric thresholds or the corresponding fallback. [Initial distinct-passage measurements](2026-12-02-sentence-deletion.json)

## Reproduction

The commands use the pinned MiniLM FP32 graph, frozen corpus and query vectors, and existing embedding cache from the preceding study. Every fresh embedding input is recorded against a shared token allowance. The Python interpreter shown has the same NumPy, ONNX and ONNX Runtime dependencies as the earlier ablations. [Preceding study](2026-12-02-attention-refine.md) · [Deletion scorer and timing checks](2026-12-02-redundant-attention.md)

```powershell
$trial = 'benchmarks/.cache/sentence-deletion/a861134f7756095bce9c'
$anchors = Join-Path $trial 'all-anchors'
$python = 'benchmarks/.cache/attention-refine/python/Scripts/python.exe'
$validation = @('confirmation', 'fresh', 'holdout', 'replication')
$folds = @('development') + $validation

node benchmarks/sentence-deletion-inputs.mjs @folds
& $python benchmarks/sentence-deletion-features.py $trial @folds
node benchmarks/sentence-deletion-run.mjs development simple
node benchmarks/sentence-deletion-run.mjs development effects
& $python benchmarks/sentence-deletion-report.py select $trial
foreach ($fold in $validation) { node benchmarks/sentence-deletion-run.mjs $fold final }
& $python benchmarks/sentence-deletion-report.py report $trial

node benchmarks/sentence-deletion-anchors.mjs inputs @folds
& $python benchmarks/sentence-deletion-anchor-features.py $anchors @folds
node benchmarks/sentence-deletion-anchors.mjs evaluate development
& $python benchmarks/sentence-deletion-anchors-report.py $anchors select
node benchmarks/sentence-deletion-anchors.mjs evaluate @validation
& $python benchmarks/sentence-deletion-anchors-report.py $anchors
node benchmarks/sentence-deletion-extra-level.mjs @validation
& $python benchmarks/sentence-deletion-anchors-report.py $anchors extra
```
