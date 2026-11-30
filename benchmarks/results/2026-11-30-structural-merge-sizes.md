# Structural merge size sweep

**Keep 256 tokens as the default on the evidence from the validated finalists.** The larger values that looked strong on development did not establish a validation advantage. A 192-token limit is a useful alternative for semantic retrieval when shorter, more focused passages matter and default reranking is enabled. Its coverage advantage is uncertain, and it produces more chunks. This study does not establish a universally optimal limit.

The [previous comparison](2026-11-29-structural-merge-budget.md) varied chunk budgets while comparing a structural merge limit of 256 with no extra limit. This follow-up sweeps **128, 192, 256, 320, 384, 448 and 512 tokens**, with **both `maxChunkSize` and `maxPassageSize` fixed at 512 tokens**. The 512 endpoint reuses `Infinity`, which is equivalent here after the passage ceiling is applied.

[Frozen protocol](../structural-merge-sizes-protocol.json) · [Complete numerical results, domain breakdowns and intervals](2026-11-30-structural-merge-sizes.json)

The protocol was frozen on November 29 and the analysis completed on November 30. All seven limits were measured on 758 development questions. Before inspecting the new validation results, two new values per strategy were selected for evaluation on 2,126 questions and 249 indexed documents. The 256 and 512 reference results were reused after checking their configuration and implementation fingerprints. The combined corpus contains 315 documents and 2,884 saved questions; these are reused benchmark splits, not new blind data.

The encoder, tokenizer, hierarchy traversal, semantic cutoff, paragraph joins, reading budget, scoring weights and overlap filtering remain fixed. The semantic index retains its blocks companion with a 256-token chunk target. **A structural merge limit below 256 also affects that companion**, matching the public API's global option. This is not an isolated change to the semantic layout alone.

## Development sweep

The primary measurements disable reranking to compare chunking. Percentages average questions within domain and then domains equally. Complete-five coverage requires the union of up to five returned passages to cover all evidence in one accepted reference alternative.

| Structural merge limit | Blocks: complete first (%) | Blocks: complete five (%) | Semantic: complete first (%) | Semantic: complete five (%) |
|---|---:|---:|---:|---:|
| 128 | 60.83 | 83.97 | 58.25 | 81.75 |
| 192 | 58.44 | 84.03 | 59.91 | 84.83 |
| 256 | 57.45 | 83.69 | 60.28 | 84.38 |
| 320 | 59.84 | 85.64 | 61.53 | 83.76 |
| 384 | 60.17 | 82.14 | 60.55 | 82.68 |
| 448 | 62.64 | 85.23 | 61.64 | 85.09 |
| 512 / no extra limit | 63.48 | 85.40 | 61.26 | 82.78 |

Blocks selection maximized the mean of first-hit and top-five coverage. Semantic selection prioritized top-five coverage, following the existing benchmark guidance. Values within 0.15 percentage points of the best objective were treated as ties, preferring the existing 256 limit when eligible, then shorter first passages.

The overall development nominees were **512 for blocks** and **448 for semantic**. The two strongest new values were **448 and 320 for blocks**, and **448 and 192 for semantic**. Those finalists were frozen before validation; the second value is a sensitivity check. The 128 and 384 settings, and the unselected strategy/size combinations, remain development-only results. Default-reranking results for the full development grid are also in the JSON artifact.

## Validation without reranking

These are the pooled original validation pools, with each question counted once. Evidence F1 measures the first passage's overlap with annotated evidence using non-whitespace source positions; it describes evidence focus rather than generated-answer quality.

| Strategy | Merge limit | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first-passage tokens |
|---|---:|---:|---:|---:|---:|
| Blocks | 256 | 69.90 | 91.36 | 22.34 | 398 |
| Blocks | 320 | 69.28 | 91.65 | 21.69 | 402 |
| Blocks | 448 | 65.20 | 91.95 | 19.10 | 427 |
| Blocks | 512 | 67.60 | 92.66 | 18.56 | 442 |
| Semantic | 192 | 69.95 | 90.79 | 25.21 | 387 |
| Semantic | 256 | 69.41 | 92.10 | 23.13 | 398 |
| Semantic | 448 | 70.21 | 90.88 | 23.11 | 397 |
| Semantic | 512 | 69.72 | 90.07 | 23.42 | 398 |

For blocks, 320 is close to 256: first-hit coverage changes by −0.62 points and top-five coverage by +0.29 points, with both intervals including zero. At 448, first-hit coverage falls by **4.70 points** (paired 95% interval −7.34 to −1.80), while the estimated top-five gain is only 0.59 points (−1.03 to +2.06). Passage focus also falls.

Semantic's development winner, 448, changes validation top-five coverage by **−1.22 points** (−4.25 to +0.27) relative to 256. The 192 alternative changes it by **−1.31 points** (−4.44 to +0.25). Neither establishes a coverage improvement without reranking. At 192, first-passage F1 improves by 2.08 points (+0.80 to +3.38), and first passages are about 10 tokens shorter.

## Validation with current default reranking

The second pass keeps the same chunks and uses the current default BM25 blend with the original query text.

| Strategy | Merge limit | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first-passage tokens |
|---|---:|---:|---:|---:|---:|
| Blocks | 256 | 71.40 | 91.88 | 23.12 | 399 |
| Blocks | 320 | 70.59 | 91.95 | 22.23 | 402 |
| Blocks | 448 | 67.59 | 93.16 | 19.57 | 433 |
| Blocks | 512 | 69.16 | 93.62 | 18.82 | 445 |
| Semantic | 192 | 71.32 | 92.58 | 25.50 | 389 |
| Semantic | 256 | 71.67 | 91.96 | 23.65 | 399 |
| Semantic | 448 | 72.24 | 92.20 | 23.80 | 403 |
| Semantic | 512 | 72.45 | 92.02 | 23.78 | 403 |

Blocks320 changes first-hit coverage by −0.82 points (−3.20 to +1.39) and top-five coverage by +0.07 points (−0.73 to +0.87). It offers no convincing coverage gain, while first-passage F1 falls by 0.89 points (−1.75 to −0.07). Blocks448 again loses first-hit coverage, by **3.81 points** (−6.33 to −1.32), and evidence F1, by 3.55 points (−4.78 to −2.33). Its estimated top-five gain of 1.28 points has a wide interval, −0.81 to +4.41.

Semantic192 is the most interesting alternative to 256 in this pass:

- First-hit coverage changes by **−0.36 points**, interval −3.68 to +2.06.
- Top-five coverage changes by **+0.61 points**, interval −0.13 to +1.37.
- First-passage evidence F1 improves by **1.85 points**, interval +0.74 to +2.93.
- Mean first-passage length falls from **399.1 to 389.3 tokens**, a change of −9.81 tokens, interval −18.19 to −4.31.

The focus and length changes are clearer than the coverage changes. Semantic448 is close to 256 on pooled default retrieval: first-hit coverage changes by +0.57 points and top-five coverage by +0.24, both with intervals spanning zero. Its extra embedding input, described below, makes that a weak reason to increase the default.

All intervals use the same 2,000 paired source-cluster bootstrap samples within domain, retaining each source's questions together and holding search pools fixed. They are unadjusted descriptive intervals across reused data and several comparisons.

## Search-pool variation

These changes are top-five percentage points relative to limit 256, with default reranking. Shared pools repeat questions against all sources in their split and are not added to the pooled original-pool score.

| Pool | Blocks320 | Blocks448 | Semantic192 | Semantic448 |
|---|---:|---:|---:|---:|
| Confirmation, original | +0.49 | +3.25 | +0.99 | +1.26 |
| Fresh, original | −1.25 | −0.29 | −0.77 | −0.33 |
| Holdout, original | −0.39 | +1.63 | +1.29 | −0.55 |
| Replication, original | +2.19 | +0.94 | +4.37 | −0.33 |
| Fresh, shared | −1.86 | −1.16 | −0.14 | −0.47 |
| Holdout, shared | +1.42 | +2.73 | −3.06 | −2.37 |
| Replication, shared | +3.99 | +4.71 | +3.26 | −4.37 |

For example, semantic192 gains coverage on replication but loses it on shared holdout. The variation argues against treating its small pooled coverage gain as a universal improvement. The JSON includes every pool's first-hit, focus and length results, domain breakdowns and paired intervals.

## Fragmentation and embedding footprint

Counts below cover the 249 validation documents. Keys are deduplicated within each source and summed; token totals are logical embedding input, independent of cache hits or provider charges. Semantic core counts include both layouts.

| Strategy | Merge limit | Cores | Index embedding keys | Index embedding input tokens |
|---|---:|---:|---:|---:|
| Blocks | 256 | 6,474 | 22,745 | 2,130,763 |
| Blocks | 320 | 5,293 | 22,290 | 2,247,582 |
| Blocks | 448 | 3,805 | 21,450 | 2,379,511 |
| Blocks | 512 | 3,311 | 21,100 | 2,416,896 |
| Semantic | 192 | 17,634 | 27,502 | 3,374,588 |
| Semantic | 256 | 13,978 | 27,160 | 3,629,580 |
| Semantic | 448 | 11,474 | 28,791 | 4,382,770 |
| Semantic | 512 | 10,974 | 28,477 | 4,412,017 |

Semantic192 produces **26.2% more cores** than 256, including more short fragments, while index-key count rises only 1.3% and index embedding input falls by 7.0%. Including boundary-detection embeddings, input falls from 4,993,406 to 4,675,594 tokens, about 6.4%. This is a trade-off between more candidate chunks, shorter embedding texts and more focused displayed passages; no latency conclusion is drawn from these runs.

Semantic448 has fewer cores but requires 20.8% more index embedding input than 256. Its retrieval scores do not establish an improvement that justifies that increase. Blocks320 and blocks448 also reduce core counts while increasing embedding input.

The merge limit is not a ceiling on every chunk or displayed passage. Individual paragraphs may remain larger, and the reader has its own 512-token budget. That is why a 192-token merge limit can return a passage of roughly 389 tokens.

## Verification, scope and reproduction

The sweep ran **42,720 new library searches** and reused **33,624 reference searches**. Every reused reference's metrics reproduced the preceding report exactly. Configuration, implementation and protocol fingerprints are checked, along with question order, question text, accepted evidence and source hashes. The runner checks every core against its chunk budget and every candidate passage against the reading ceiling and canonical source bounds. The result JSON records hashes for all input snapshots.

Recorded new embedding precomputation was 383 provider requests, 2,802 inputs and 725,022 input tokens. The cache and execution logs preserve completed work and usage if a bounded run stops early. These provider counts are distinct from library search counts.

This follow-up adds benchmark support and reports; it does not change production defaults. It scores `passage.text`, not optional introduction metadata or direct node searches. It covers one encoder, token sizing and the fixed 512-token chunk/passage setting. It does not establish an optimum for character budgets, other chunk budgets, JSON-specific workloads, semantic coherence or generated answers. In particular, smaller limits were not separately validated for standalone blocks with the default 256-token chunk target.

```sh
node benchmarks/structural-merge-budget.mjs --study=sizes development
python benchmarks/structural-merge-sizes.py select
node benchmarks/structural-merge-budget.mjs --study=sizes confirmation fresh holdout replication --selected
python benchmarks/structural-merge-sizes.py report
```

Python requires NumPy; this workspace uses `benchmarks/.cache/semantic-python/Scripts/python.exe`. Add `--new-tokens=N` when intentionally rebuilding missing embeddings; the default allowance is zero. `--strategy=blocks` or `--strategy=semantic` runs one family. The [runner documentation](../README.md) describes the caches and the preceding study's corpus prerequisites.
