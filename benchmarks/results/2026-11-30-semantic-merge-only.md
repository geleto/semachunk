# Semantic merging without size-forced splitting

Date: 2026-11-30.

Semantic chunk construction now uses size only to limit new structural merges. Semantic cuts, authored scopes and omissions still subdivide original blocks. `maxPassageSize` controls added context and never changes chunk boundaries. A larger core is returned whole without neighbors; this study does not clip it for grading.

**Keep the implementation change and retain the existing 512-token merge target / 0.15 threshold.** The development-selected 256/0.20 candidate did not establish an improvement on validation and lowered first-result scores. No alternative replacement was selected from validation. The character merge target remains 2,048; passage expansion remains 512 tokens / 2,048 characters; the structural companion remains 256 tokens.

At a common 1,024-token passage target, removing forced splitting raises dense first-hit coverage from **74.71% to 75.41%** while top-five coverage stays nearly unchanged (**95.21% to 95.19%**). The first-hit difference is uncertain: its paired 95% interval is -0.22 to +3.74 percentage points. Default retrieval is essentially tied: first hits **78.59% to 78.65%**, top fives **94.83% to 94.82%**. This supports keeping the simpler separation of merging and semantic splitting, but does not establish a broad retrieval improvement.

At the production 512-token passage target, dense top-five coverage improves **88.99% to 89.50%** (paired difference +0.51 points, interval +0.10 to +0.98). Mean first-passage length also grows from 376.1 to 391.7 tokens. Default first-hit coverage changes **70.56% to 70.87%**, top-five coverage **90.38% to 90.40%**, and first evidence F1 **26.95% to 26.84%**. These results reflect the new whole-core policy as well as changed boundaries; they are not comparisons at a fixed hard display ceiling.

The 256/0.20 nominee nearly doubles semantic core count relative to the new 512/0.15 implementation (9,572 versus 5,103). Its development coverage gain does not carry into the matched 1,024-token validation comparison. At the 512-token reader it gains dense top-five coverage but loses first-hit evidence F1, with a paired F1 difference of -0.75 points [-1.39, -0.08]. That tradeoff does not justify replacing the incumbent defaults.

## Method

32 development configurations: merge targets 256, 512, 1,024 and 2,048 tokens, each at thresholds 0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.40 and 0.55. The corpus has 315 sources and 2,884 questions. Development uses 66 sources / 758 questions; validation combines the other 249 sources / 2,126 questions once. Seven domains receive equal weight. Shared search pools are reported separately.

Dense retrieval (`rerank:false`) is primary. Default retrieval uses the existing BM25 blend. Both use the same frozen query vectors, `text-embedding-3-small` / 1,536 dimensions, `cl100k_base`, source citations, evidence alternatives, five-result limit and overlap filtering. Complete@1 means the first passage contains all cited evidence. Complete@5 means the union of five contains it. Evidence F1 measures the first passage against cited source evidence. Passage lengths count all displayed tokens.

The prespecified practical selector requires mean and p95 first-passage lengths within 110% of the old 512/0.15 baseline, then prioritizes complete@5, complete@1 and F1 with a 0.15-point near-tie tolerance. It selected 256/0.20; unrestricted coverage selection chose the same setting. First-hit selection chose 256/0.15. All choices were frozen before validation. The unchanged settings and earlier 1,024/0.05 reference remain controls.

## Validation at a 1,024-token expansion target

### Dense retrieval

| Configuration | Complete@1 | Complete@5 | First F1 | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| capped 512 / 0.15 | 74.71% | 95.21% | 23.48% | 667.2 | 3122.3 |
| capped 1024 / 0.05 | 74.70% | 94.78% | 23.49% | 660.8 | 3105.3 |
| merge-only 512 / 0.15 | 75.41% | 95.19% | 23.51% | 673.0 | 3108.8 |
| merge-only 1024 / 0.05 | 75.41% | 94.93% | 23.50% | 671.8 | 3106.0 |
| merge-only 256 / 0.15 | 75.26% | 95.15% | 23.43% | 675.2 | 3109.5 |
| merge-only 256 / 0.20 | 74.40% | 94.29% | 23.36% | 666.8 | 3115.8 |

### Default retrieval

| Configuration | Complete@1 | Complete@5 | First F1 | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| capped 512 / 0.15 | 78.59% | 94.83% | 24.11% | 672.3 | 3151.1 |
| capped 1024 / 0.05 | 78.49% | 95.23% | 24.42% | 667.9 | 3123.3 |
| merge-only 512 / 0.15 | 78.65% | 94.82% | 24.08% | 682.1 | 3149.7 |
| merge-only 1024 / 0.05 | 78.32% | 94.91% | 24.26% | 696.8 | 3141.5 |
| merge-only 256 / 0.15 | 77.91% | 94.99% | 24.16% | 683.0 | 3138.7 |
| merge-only 256 / 0.20 | 77.74% | 94.95% | 24.20% | 672.6 | 3158.6 |

## Validation at the production 512-token expansion target

### Dense retrieval

| Configuration | Complete@1 | Complete@5 | First F1 | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| capped 512 / 0.15 (reader 512) | 67.62% | 88.99% | 26.63% | 376.1 | 1862.8 |
| merge-only 512 / 0.15 (reader 512) | 68.62% | 89.50% | 26.40% | 391.7 | 1893.7 |
| merge-only 256 / 0.20 (reader 512) | 67.44% | 90.56% | 25.89% | 382.4 | 1910.0 |

### Default retrieval

| Configuration | Complete@1 | Complete@5 | First F1 | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| capped 512 / 0.15 (reader 512) | 70.56% | 90.38% | 26.95% | 381.4 | 1870.0 |
| merge-only 512 / 0.15 (reader 512) | 70.87% | 90.40% | 26.84% | 395.1 | 1918.9 |
| merge-only 256 / 0.20 (reader 512) | 69.83% | 90.56% | 26.90% | 383.8 | 1927.0 |

## Paired uncertainty

Changes below compare the retained 512/0.15 settings and the development-selected 256/0.20 nominee with capped 512/0.15. Coverage and F1 differences are percentage points; lengths are tokens. Intervals use 2,000 paired source-cluster bootstrap samples within domains (seed 20261129). They are descriptive and unadjusted for the number of comparisons.

| Configuration | Reader | Mode | First coverage change [95% CI] | Top-five change [95% CI] | F1 change [95% CI] | First length change [95% CI] |
|---|---|---|---:|---:|---:|---:|
| merge-only 512 / 0.15 | 1024 | dense | +0.70 [-0.22, +3.74] | -0.02 [-0.34, +0.35] | +0.03 [-0.03, +0.15] | +5.78 [-0.86, +27.01] |
| merge-only 512 / 0.15 | 1024 | default | +0.07 [-0.22, +0.42] | -0.01 [-0.03, +0.00] | -0.04 [-0.28, +0.14] | +9.79 [-0.48, +44.59] |
| merge-only 512 / 0.15 (reader 512) | 512 | dense | +1.00 [-0.05, +4.01] | +0.51 [+0.10, +0.98] | -0.24 [-0.70, +0.08] | +15.58 [+1.93, +59.54] |
| merge-only 512 / 0.15 (reader 512) | 512 | default | +0.32 [-0.03, +0.78] | +0.02 [-0.56, +0.60] | -0.11 [-0.42, +0.17] | +13.68 [+1.84, +50.05] |
| merge-only 256 / 0.20 | 1024 | dense | -0.31 [-1.31, +0.73] | -0.91 [-3.82, +0.29] | -0.12 [-0.63, +0.36] | -0.41 [-12.22, +6.69] |
| merge-only 256 / 0.20 | 1024 | default | -0.85 [-2.20, +0.57] | +0.12 [-0.17, +0.49] | +0.09 [-0.25, +0.44] | +0.24 [-2.76, +3.49] |
| merge-only 256 / 0.20 (reader 512) | 512 | dense | -0.17 [-1.40, +1.05] | +1.57 [-0.21, +4.69] | -0.75 [-1.39, -0.08] | +6.31 [+2.49, +11.15] |
| merge-only 256 / 0.20 (reader 512) | 512 | default | -0.73 [-4.01, +1.97] | +0.18 [-0.73, +1.10] | -0.05 [-0.65, +0.55] | +2.35 [-5.91, +6.79] |

## Semantic core geometry

All 315 sources, including development. The structural companion is identical across every configuration. A merge target is not a maximum core length.

| Configuration | Cores | Mean | Median | p95 | Maximum | Above merge target | Above passage target |
|---|---:|---:|---:|---:|---:|---:|---:|
| capped 512 / 0.15 | 5,520 | 269.3 | 256.5 | 506.0 | 512 | 0 | 0 |
| capped 1024 / 0.05 | 3,243 | 458.4 | 328.0 | 1012.0 | 1,024 | 0 | 0 |
| merge-only 512 / 0.15 | 5,103 | 291.3 | 250.0 | 522.9 | 9,334 | 279 | 60 |
| merge-only 1024 / 0.05 | 2,487 | 597.7 | 220.0 | 1602.8 | 26,086 | 189 | 189 |
| merge-only 256 / 0.15 | 7,269 | 204.5 | 193.0 | 446.2 | 9,334 | 923 | 60 |
| merge-only 256 / 0.20 | 9,572 | 155.3 | 149.0 | 307.0 | 1,923 | 674 | 21 |

| Configuration | Distinct embedding inputs per source, summed | Input tokens, summed | Index embeddings |
|---|---:|---:|---:|
| capped 512 / 0.15 | 86,242 | 6,664,583 | 33,304 |
| capped 1024 / 0.05 | 84,268 | 6,605,877 | 31,129 |
| merge-only 512 / 0.15 | 85,924 | 6,579,272 | 32,887 |
| merge-only 1024 / 0.05 | 83,505 | 6,523,463 | 30,354 |
| merge-only 256 / 0.15 | 85,434 | 6,042,383 | 32,475 |
| merge-only 256 / 0.20 | 87,856 | 6,266,011 | 35,495 |

These are uncached logical embedding workloads, not API bills. Identical inputs are reused within each source. The callback pools model-sized pieces for long inputs; complete core text remains available for retrieval and display.

At retained 512/0.15 settings, 279 of 5,103 semantic cores exceed the merge target; 60 exceed 1,024 tokens. The largest core is 9,334 tokens. In aggregate validation the largest first result is 2,438 tokens at either passage target. The first-result p95 stays at 511 tokens for the 512-token reader and 1,024 for the 1,024-token reader: the change affects the long tail, which the mean alone can conceal.

## Domain results at retained 512/0.15 settings

At the common 1,024-token expansion target, changes relative to capped 512/0.15 in percentage points.

| Domain | Dense first | Dense five | Default first | Default five |
|---|---:|---:|---:|---:|
| fiction | -0.13 | -0.13 | -0.06 | -0.06 |
| spoken | +0.00 | +1.05 | +1.05 | +0.00 |
| faq | +0.00 | +0.00 | +0.00 | +0.00 |
| finance | +5.56 | +0.00 | +0.00 | +0.00 |
| government | +0.00 | +0.00 | +0.00 | +0.00 |
| papers | -0.52 | -1.04 | -0.52 | +0.00 |
| boards | +0.00 | +0.00 | +0.00 | +0.00 |

## Shared search pools

The same questions searched across all sources in each fold, comparing old and new implementations at 512/0.15. These are not added to the aggregate validation score.

| Scope | Mode | Baseline first | Merge-only first | Baseline five | Merge-only five |
|---|---|---:|---:|---:|---:|
| shared-fresh | dense | 78.31% | 78.05% | 94.43% | 94.43% |
| shared-fresh | default | 79.81% | 79.56% | 94.40% | 94.40% |
| shared-holdout | dense | 51.71% | 51.71% | 76.72% | 77.01% |
| shared-holdout | default | 56.15% | 56.79% | 78.67% | 78.24% |
| shared-replication | dense | 48.88% | 48.55% | 71.98% | 71.76% |
| shared-replication | default | 53.12% | 53.01% | 80.99% | 80.88% |

## Inspected gains and losses

The saved examples include source citations, evidence ranges, actual token counts and excerpts for every finalist and the retained settings. These are examples of observed changes, not a representative sample or tuning inputs.

- **Retained 512/0.15, gained dense top five:** the QMSum question about Meilyr Rowlands and an additional challenge for secondary schools gains complete evidence. Total displayed tokens fall slightly, from 5,051 to 5,041; the gain is not explained by a larger reading window.
- **Retained 512/0.15, lost dense top five:** the paper question “what dataset is used?” (`1809.08899`) loses complete coverage, with first-result evidence F1 falling from 68.25% to 47.92%. First-passage length changes only from 1,012 to 1,000 tokens.
- **Retained 512/0.15, lost in both modes:** “Where did the peasant keep on?” in `rooster-handmill-swarm-of-hornets` previously returns a window beginning at source offset 322, covering the evidence at 351–368. The new top window begins at 657 and misses that sentence. Two candidate passages still contain the evidence; the selected window and overlap filtering leave one displayed result. Its length is almost unchanged, 1,007 to 1,009 tokens. This is a retrieval/window-placement regression, not dropped source content.
- **Rejected 256/0.20 nominee:** a PepsiCo vote-summary question loses dense top-five coverage despite displaying 2,312 tokens instead of 2,261. The earlier result includes the relevant proposal summary; the replacement set stops before it. This illustrates why the development top-five gain was not enough to change defaults.

## Full development sweep

Dense retrieval only; all results and both modes are in the JSON report. These rows were used for selection, not included in aggregate validation.

| Merge target | Threshold | Complete@1 | Complete@5 | First F1 | Mean first tokens | p95 first tokens |
|---:|---:|---:|---:|---:|---:|---:|
| 256 | 0.05 | 66.59% | 84.75% | 25.39% | 781.1 | 1023.0 |
| 256 | 0.10 | 66.59% | 84.72% | 25.53% | 584.7 | 1023.0 |
| 256 | 0.15 | 67.15% | 89.54% | 25.78% | 580.3 | 1023.0 |
| 256 | 0.20 | 65.32% | 91.74% | 24.97% | 586.7 | 1023.0 |
| 256 | 0.25 | 63.08% | 91.82% | 24.25% | 581.5 | 1023.0 |
| 256 | 0.30 | 63.67% | 86.25% | 24.65% | 568.8 | 1023.0 |
| 256 | 0.40 | 62.59% | 82.63% | 24.40% | 555.5 | 1024.0 |
| 256 | 0.55 | 62.76% | 87.36% | 23.97% | 558.9 | 1024.0 |
| 512 | 0.05 | 66.59% | 84.75% | 25.40% | 781.1 | 1023.0 |
| 512 | 0.10 | 66.64% | 84.67% | 25.62% | 584.4 | 1023.0 |
| 512 | 0.15 | 66.53% | 84.70% | 25.65% | 583.5 | 1023.0 |
| 512 | 0.20 | 64.67% | 87.57% | 24.91% | 583.0 | 1023.0 |
| 512 | 0.25 | 63.94% | 87.03% | 24.60% | 577.8 | 1023.0 |
| 512 | 0.30 | 62.87% | 83.86% | 24.48% | 576.1 | 1023.0 |
| 512 | 0.40 | 61.99% | 82.63% | 24.20% | 563.6 | 1024.0 |
| 512 | 0.55 | 62.70% | 85.01% | 23.96% | 558.8 | 1024.0 |
| 1024 | 0.05 | 66.59% | 84.75% | 25.39% | 781.1 | 1023.0 |
| 1024 | 0.10 | 66.61% | 84.75% | 25.57% | 584.6 | 1023.0 |
| 1024 | 0.15 | 65.91% | 85.32% | 25.41% | 583.3 | 1023.0 |
| 1024 | 0.20 | 64.70% | 87.57% | 24.90% | 583.0 | 1023.0 |
| 1024 | 0.25 | 63.24% | 87.11% | 24.52% | 577.9 | 1023.1 |
| 1024 | 0.30 | 62.79% | 83.84% | 24.48% | 576.1 | 1023.0 |
| 1024 | 0.40 | 61.96% | 82.63% | 24.20% | 563.6 | 1024.0 |
| 1024 | 0.55 | 62.70% | 85.01% | 23.96% | 573.5 | 1024.0 |
| 2048 | 0.05 | 66.59% | 84.75% | 25.39% | 781.1 | 1023.0 |
| 2048 | 0.10 | 66.59% | 84.75% | 25.57% | 584.6 | 1023.0 |
| 2048 | 0.15 | 65.94% | 85.34% | 25.41% | 584.0 | 1023.0 |
| 2048 | 0.20 | 64.65% | 85.24% | 24.85% | 584.0 | 1023.0 |
| 2048 | 0.25 | 63.24% | 84.70% | 24.52% | 578.3 | 1024.0 |
| 2048 | 0.30 | 62.81% | 81.48% | 24.48% | 576.1 | 1023.0 |
| 2048 | 0.40 | 61.96% | 80.25% | 24.20% | 563.6 | 1024.0 |
| 2048 | 0.55 | 62.70% | 85.01% | 23.96% | 573.5 | 1024.0 |

## Integrity and reproduction

Verified identical structural companion cores, source/query identities and citation mapping; 419,299 development shared-vector comparisons and 508,136 finalist/reference comparisons. For 512/0.15 and 256/0.20, changing the passage target between 512 and 1,024 leaves every core identical across all five folds. Every candidate passage was checked: a fitting core expands within its target, while an oversized core is returned exactly and receives no neighbors.

The study ran 92,884 new public searches. New embedding usage, including warming the cache: 285 requests / 997,423 input tokens. Actual usage and checkpoint hashes are recorded in the JSON report.

Runtime: `433a66e980d43d58e995c33746d6f38167510e7135931b4a116c0f53bb3e386d`. Production matches this measured runtime exactly; the incumbent defaults were retained after validation.

[Protocol](../semantic-merge-only-protocol.json) | [Runtime metadata](../semantic-merge-only-runtime.json) | [JSON results](2026-11-30-semantic-merge-only.json) | [Gained/lost examples](2026-11-30-semantic-merge-only-examples.json) | [Reproduction commands](../README.md)

## Limits

The splits have been used in preceding experiments. This is a comparison with one encoder and token sizing, not a new unseen benchmark or a generated-answer evaluation. A large coherent original node can still exceed the target, and the embedding callback must handle its provider limit. Choosing a subset of that core for display remains future work. No query-aware reader, new merge scopes or scoring changes were added to this experiment.
