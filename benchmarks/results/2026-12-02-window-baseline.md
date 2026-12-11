# Ordinary sliding windows versus semantic-anchored passages

Date: 2026-12-02. The comparison does not establish equivalence or a reliable practical winner between count-matched ordinary and semantic-anchored windows.

Historical version-1 results. The count-matched arm was subsequently removed at the user's request. Current benchmark code uses protocol version 2 with semantic and fixed-stride windows only; the commands below describe the original run and no longer replay this three-arm experiment from the current code.

The primary comparison embeds and returns each candidate as exactly the same text. It tests window construction with pure window cosine, plus the unchanged lexical reranker as a second mode. These scores are not directly comparable with the earlier combined production scorer, which also blended core-derived paragraph/section scores and structural candidates.

## Fixed design

- Semantic: existing reader passages, with duplicate cited spans removed in source order.
- Uniform-matched: the same target count of windows per authored reader scope, with evenly spaced token starts and a 512-token ceiling. It uses semantic counts to match experimental index size, but no similarity scores or labels to choose positions.
- Oversized semantic cores and passages spanning reader scopes are held identical in semantic and uniform-matched. This preserves the current reader contract; their counts are reported below.
- Stride256: ordinary 512-token windows every 256 tokens, with an end-aligned final window. It uses no semantic counts or exception windows. Its index size and handling of oversized cores differ, so it is a practical secondary control.
- All ordinary windows respect the same authored section/article/record scope boundaries. They can cut sentences, but preserve Unicode characters and exact source citations.
- Window-only search isolates the window representation. The combined diagnostic adds the same unchanged structural companion to every arm.
- All three arms were fixed before retrieval outcomes. There was no development selection or validation retuning.
- Validation uses 2,126 questions on four previously used folds; it is not a new untouched confirmation set.
- Paired intervals use 2,000 source-cluster bootstrap replicates within equally weighted domains. Non-inferiority requires lower 95% bounds above −1pp complete@5 and −0.5pp complete@1; an insignificant difference alone is insufficient.

## Validation results

| Index | Window rule | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |
|---|---|---:|---:|---:|---:|
| windows | semantic | 59.32% | 87.84% | 62.11% | 91.09% |
| windows | uniform-matched | 56.07% | 88.06% | 62.63% | 89.54% |
| windows | stride256 | 51.10% | 85.81% | 56.95% | 87.85% |
| combined | semantic | 68.60% | 90.74% | 70.92% | 90.75% |
| combined | uniform-matched | 68.32% | 90.54% | 70.69% | 90.72% |
| combined | stride256 | 66.59% | 90.24% | 70.61% | 90.92% |

The count-matched ordinary control is nearly tied on dense top-five coverage, but has lower dense first-hit coverage and lower reranked top-five coverage. Neither contrast establishes equivalence under the fixed margins. With the shared structural companion, point estimates are much closer, so this experiment also does not demonstrate a large contribution from semantic anchoring in the combined index.

The standalone stride control has 5,266 validation windows versus 4,125 semantic windows (27.7% more), yet loses in window-only retrieval. Its strict 512-token ceiling also removes whole oversized passages: this is not a clean attribution of the entire gap to semantic placement. No production change or success commit is warranted by the fixed decision rules.

## Paired changes from semantic windows

| Index / arm / mode | Complete@1 change [95% CI] | Complete@5 change [95% CI] | Non-inferior |
|---|---:|---:|---|
| windows/uniform-matched/dense | -3.24pp [-7.01, 0.63] | 0.22pp [-1.58, 2.18] | False |
| windows/stride256/dense | -8.22pp [-14.48, -3.73] | -2.03pp [-5.36, 1.27] | False |
| windows/uniform-matched/default | 0.52pp [-3.16, 3.91] | -1.56pp [-3.40, 0.17] | False |
| windows/stride256/default | -5.16pp [-11.57, 0.91] | -3.25pp [-5.42, -1.07] | False |
| combined/uniform-matched/dense | -0.27pp [-1.00, 0.39] | -0.20pp [-1.24, 0.79] | False |
| combined/stride256/dense | -2.01pp [-5.98, 0.55] | -0.50pp [-1.47, 0.36] | False |
| combined/uniform-matched/default | -0.24pp [-0.81, 0.33] | -0.03pp [-1.08, 1.14] | False |
| combined/stride256/default | -0.31pp [-3.44, 2.75] | 0.17pp [-0.62, 0.99] | False |

## Candidate geometry

Counts are unique cited occurrences, not raw chunk counts. Token means include shared oversized exceptions where applicable. Coverage counts non-whitespace canonical source characters; the multiplier measures repeated coverage across overlapping candidates.

| Fold | Arm | Windows | Mean tokens | p95 tokens | Source coverage | Coverage multiplier |
|---|---|---:|---:|---:|---:|---:|
| development | semantic | 848 | 353.4 | 512.0 | 99.68% | 1.34 |
| development | uniform-matched | 843 | 359.0 | 512.0 | 99.68% | 1.35 |
| development | stride256 | 1093 | 340.2 | 512.0 | 99.92% | 1.66 |
| confirmation | semantic | 1114 | 329.7 | 543.3 | 99.50% | 1.24 |
| confirmation | uniform-matched | 1086 | 338.2 | 545.5 | 99.47% | 1.24 |
| confirmation | stride256 | 1514 | 313.9 | 512.0 | 99.82% | 1.60 |
| fresh | semantic | 1075 | 450.7 | 552.6 | 99.98% | 1.38 |
| fresh | uniform-matched | 1057 | 461.6 | 555.2 | 99.94% | 1.39 |
| fresh | stride256 | 1364 | 448.7 | 512.0 | 99.98% | 1.73 |
| holdout | semantic | 1093 | 436.5 | 552.4 | 100.00% | 1.39 |
| holdout | uniform-matched | 1060 | 449.6 | 556.1 | 99.99% | 1.39 |
| holdout | stride256 | 1335 | 446.0 | 512.0 | 100.00% | 1.73 |
| replication | semantic | 843 | 454.0 | 554.5 | 100.00% | 1.39 |
| replication | uniform-matched | 829 | 463.1 | 559.8 | 100.00% | 1.40 |
| replication | stride256 | 1053 | 453.0 | 512.0 | 100.00% | 1.73 |

| Fold | Matched count ratio | Shared oversized cores | Shared cross-scope cores |
|---|---:|---:|---:|
| development | 99.41% | 29 | 13 |
| confirmation | 97.49% | 68 | 17 |
| fresh | 98.33% | 69 | 24 |
| holdout | 96.98% | 64 | 8 |
| replication | 98.34% | 49 | 6 |

## Domain effects

Complete@5 changes in the primary window-only dense comparison, in percentage points.

| Domain | Uniform-matched | Stride256 |
|---|---:|---:|
| fiction | -0.26 | -1.17 |
| spoken | -5.26 | -3.16 |
| faq | 0.00 | -1.16 |
| finance | 0.00 | -5.56 |
| government | -0.58 | -0.58 |
| papers | 2.08 | -2.60 |
| boards | 5.56 | 0.00 |

## Passage focus and returned tokens

| Index / rule | Default first-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |
|---|---:|---:|---:|
| windows/semantic | 24.96% | 448.3 | 1950.9 |
| windows/uniform-matched | 25.09% | 456.8 | 2001.7 |
| windows/stride256 | 24.47% | 379.4 | 1901.5 |
| combined/semantic | 27.03% | 390.0 | 1922.4 |
| combined/uniform-matched | 27.37% | 390.7 | 1935.4 |
| combined/stride256 | 26.98% | 380.0 | 1893.5 |

## Why the standalone comparison needs care

These diagnostics were added after the fixed retrieval results; they explain the result and do not select a replacement configuration.

| Rule | Questions with all cited evidence in some single candidate (equal-domain macro) |
|---|---:|
| semantic | 93.07% |
| uniform-matched | 91.57% |
| stride256 | 91.72% |

This is an oracle ceiling for first-hit coverage, regardless of ranking. Ordinary windows can divide evidence that one semantic window contains. Both ordinary rules also win individual questions; the JSON report records the first top-five win and loss per domain in frozen source order.

| Standalone stride losses | Total questions | Semantic success used an oversized passage |
|---|---:|---:|
| dense: First hit | 306 | 143 |
| dense: Top five | 89 | 19 |
| default: First hit | 290 | 130 |
| default: Top five | 75 | 13 |

These are raw loss counts before subtracting gains, not domain-weighted rates. For top-five losses, the last column means removing the oversized hits from the semantic result destroys its full evidence coverage. This association is not proof that a different fixed-window ranking could not retrieve that evidence.

## Cost and checks

- 6,628 new embedding inputs; 3,370,188 provider-reported tokens in 30 requests, including the fresh drift audit.
- Fresh/frozen embedding audit minimum cosine: 0.9999995650; fixed acceptance threshold 0.9999.
- Sum of preparation/embedding/evaluation process times: 476.6s; largest process RSS 986 MiB.
- Existing core/query vectors, corpus identities and semantic geometry were checked against the previous experiment. New provider inputs were allowlisted and assigned numeric token allowances before requests.
- All three benchmark checks pass. Every experimental window hit was checked against its exact embedding input and source citations. Tests cover Unicode-safe cuts, token ceilings, structural boundaries, duplicate occurrences, identical-arm ranking parity, and pure full-window cosine.
- The semantic geometry was replayed to build the experimental control and structural companion. These preparation timings are not a production indexing-cost comparison. The standalone stride rule itself requires no semantic embeddings to place its windows.
- Run directory: `benchmarks/.cache/window-baseline/59140bd0199458d40a20`.
- [Machine-readable results](2026-12-02-window-baseline.json) contain all folds, modes, geometry, confidence intervals and artifact checksums.

## Original run commands (historical)

```sh
node --test benchmarks/window-baseline-checks.mjs
node benchmarks/window-baseline-run.mjs development census
node benchmarks/window-baseline-run.mjs development
node benchmarks/window-baseline-run.mjs confirmation
node benchmarks/window-baseline-run.mjs fresh
node benchmarks/window-baseline-run.mjs holdout
node benchmarks/window-baseline-run.mjs replication
python benchmarks/window-baseline-report.py report benchmarks/.cache/window-baseline/59140bd0199458d40a20
```
