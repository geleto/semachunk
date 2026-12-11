# Sentence-level preview pruning

Sentence attention did not pass the frozen retrieval criteria; keep the unpruned preview.

The original semantic core stays verbatim. A global attention-score threshold independently keeps or removes each complete context unit. Every preview can retain all, some or none of its removable context; there is no retention quota or forced survivor. Each retained text is both embedded and returned. No refill, new context or directional windows were introduced.

The score averages attention in both directions across all heads and layers, scales it by input length, and takes the strongest link to a core unit. A score of 1 is the uniform-attention reference. The threshold is neither a probability nor a percentage of context to retain.

Development froze **attention-t0p5**, independent **cosine-t0p5**, and cheaper comparator **cosine-t0p5**. The validation set contains 2,126 questions from previously used folds; it is not independent confirmation.

## Retrieval results

| Index | Arm | Dense first | Dense five | Default first | Default five |
|---|---|---:|---:|---:|---:|
| windows | unpruned | 59.32% | 87.84% | 62.11% | 91.09% |
| windows | attention-t0p5 | 58.61% | 87.33% | 61.38% | 89.73% |
| windows | cosine-t0p5 | 56.12% | 84.86% | 58.99% | 88.25% |
| windows | cosine-rate | 57.87% | 86.53% | 62.25% | 89.08% |
| windows | drop-context | 57.07% | 85.15% | 60.19% | 88.01% |
| windows | random-mean | 57.86% | 86.93% | 61.25% | 90.14% |
| combined | unpruned | 68.60% | 90.74% | 70.92% | 90.75% |
| combined | attention-t0p5 | 68.76% | 90.59% | 70.99% | 90.62% |
| combined | cosine-t0p5 | 67.05% | 89.61% | 70.06% | 89.58% |
| combined | cosine-rate | 68.25% | 90.18% | 70.49% | 90.02% |
| combined | drop-context | 67.20% | 90.11% | 70.29% | 90.10% |
| combined | random-mean | 68.22% | 90.50% | 70.52% | 90.45% |

## Paired attention changes

Changes are attention minus comparator. Intervals use 2,000 paired source-cluster bootstrap replicates within equally weighted domains.

| Index / mode / comparator | First change [95% CI] | Five change [95% CI] |
|---|---:|---:|
| windows/dense/unpruned | -0.71pp [-2.14, 0.70] | -0.51pp [-1.13, 0.12] |
| windows/dense/drop-context | 1.54pp [-1.65, 5.92] | 2.18pp [-1.22, 5.52] |
| windows/dense/cosine-t0p5 | 2.49pp [-1.31, 6.97] | 2.47pp [0.56, 4.24] |
| windows/dense/cosine-rate | 0.74pp [-0.40, 1.83] | 0.80pp [-0.39, 1.84] |
| windows/dense/random-mean | 0.75pp [-0.71, 2.47] | 0.40pp [-0.31, 1.15] |
| windows/default/unpruned | -0.73pp [-2.06, 0.53] | -1.36pp [-2.83, -0.22] |
| windows/default/drop-context | 1.19pp [-1.27, 5.43] | 1.72pp [-0.65, 4.99] |
| windows/default/cosine-t0p5 | 2.39pp [-0.11, 6.19] | 1.48pp [-0.38, 3.17] |
| windows/default/cosine-rate | -0.87pp [-3.51, 1.49] | 0.65pp [-0.58, 1.76] |
| windows/default/random-mean | 0.13pp [-1.10, 1.66] | -0.41pp [-1.59, 0.60] |
| combined/dense/unpruned | 0.17pp [0.00, 0.52] | -0.15pp [-0.48, 0.00] |
| combined/dense/drop-context | 1.57pp [0.28, 4.31] | 0.48pp [0.01, 1.05] |
| combined/dense/cosine-t0p5 | 1.72pp [0.44, 4.47] | 0.98pp [0.21, 1.79] |
| combined/dense/cosine-rate | 0.52pp [0.16, 0.88] | 0.41pp [-0.10, 0.88] |
| combined/dense/random-mean | 0.54pp [0.18, 1.09] | 0.09pp [-0.28, 0.47] |
| combined/default/unpruned | 0.06pp [-0.04, 0.25] | -0.13pp [-0.48, 0.04] |
| combined/default/drop-context | 0.70pp [0.19, 1.19] | 0.51pp [0.05, 1.05] |
| combined/default/cosine-t0p5 | 0.93pp [0.30, 1.64] | 1.04pp [0.41, 1.72] |
| combined/default/cosine-rate | 0.50pp [0.15, 0.87] | 0.59pp [0.00, 1.16] |
| combined/default/random-mean | 0.47pp [0.19, 0.85] | 0.17pp [-0.09, 0.51] |

## Selector coverage

The selector reads the complete preview at its native 512 WordPiece limit. It never truncates a preview or core. All arms retain the original preview when it cannot be scored. cl100k retrieval tokens and selector WordPieces are different units.

| Fold | Preview anchors | Eligible | Selector overflow | No removable context |
|---|---:|---:|---:|---:|
| development | 848 | 166 | 201 | 481 |
| confirmation | 1114 | 227 | 185 | 702 |
| fresh | 1075 | 300 | 370 | 405 |
| holdout | 1093 | 292 | 384 | 417 |
| replication | 843 | 202 | 305 | 336 |

## Retained context and random controls

The fractions below are outcomes, not quotas, and use only removable context in eligible previews. The attention threshold and independent cosine threshold are frozen from development. For volume diagnostics, cosine-rate and random probability are calibrated from each fold's aggregate attention retention without query labels. Random controls use all twenty prespecified seeds, never a selected seed.

| Fold | Attention retained | Cosine-rate retained | Random mean retained |
|---|---:|---:|---:|
| development | 85.02% | 85.04% | 85.23% |
| confirmation | 85.46% | 85.47% | 85.16% |
| fresh | 87.69% | 87.66% | 87.47% |
| holdout | 85.35% | 85.35% | 85.22% |
| replication | 82.76% | 82.71% | 82.87% |

Validation volume-comparability check (within five percentage points): **True**. Random masks changed the retained set for 1016 of 1021 eligible validation previews.

| Fold | Attention kept none | Kept some | Kept all |
|---|---:|---:|---:|
| development | 2 | 61 | 103 |
| confirmation | 3 | 63 | 161 |
| fresh | 2 | 71 | 227 |
| holdout | 4 | 76 | 212 |
| replication | 2 | 65 | 135 |

## Exposed-query diagnostic

1,227 validation questions have an eligible preview in their unpruned dense top five. This descriptive subgroup is determined from the baseline and is not used to select settings.

| Arm | Dense first | Dense five | Default first | Default five |
|---|---:|---:|---:|---:|
| unpruned | 58.50% | 87.97% | 60.84% | 92.01% |
| attention-t0p5 | 58.23% | 87.27% | 60.34% | 89.85% |
| cosine-t0p5 | 54.61% | 84.01% | 56.76% | 88.25% |
| cosine-rate | 56.98% | 86.17% | 61.50% | 88.89% |
| drop-context | 56.09% | 84.14% | 58.45% | 87.69% |
| random-mean | 56.28% | 86.60% | 59.60% | 90.60% |

## Evidence focus and passage length

These metrics use the actual returned text with default reranking. Evidence F1 measures cited-answer coverage relative to passage length; it is not a direct measurement of embedding noise.

| Index / arm | First-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |
|---|---:|---:|---:|
| windows/unpruned | 24.96% | 448.3 | 1950.9 |
| windows/attention-t0p5 | 25.18% | 445.3 | 1931.9 |
| windows/cosine-t0p5 | 25.25% | 426.6 | 1848.4 |
| windows/cosine-rate | 25.15% | 442.8 | 1929.5 |
| windows/drop-context | 25.78% | 418.2 | 1799.5 |
| windows/random-mean | 25.15% | 442.2 | 1922.4 |
| combined/unpruned | 27.03% | 390.0 | 1922.4 |
| combined/attention-t0p5 | 27.23% | 389.1 | 1911.5 |
| combined/cosine-t0p5 | 27.14% | 384.2 | 1893.9 |
| combined/cosine-rate | 27.10% | 387.7 | 1912.3 |
| combined/drop-context | 27.18% | 381.9 | 1878.5 |
| combined/random-mean | 26.99% | 389.0 | 1912.2 |

## Removed-evidence diagnostic

For explanation only, restore the original preview at each attention-selected rank and check whether missing evidence returns. Primary results always use the actual pruned text. Counts below are raw questions, before domain weighting; restoring text does not prove what a different ranking would have retrieved.

| Mode | First-hit gains / losses | First losses involving pruned evidence | Top-five gains / losses | Five losses involving pruned evidence |
|---|---:|---:|---:|---:|
| dense | 10 / 14 | 4 | 3 / 9 | 5 |
| default | 10 / 10 | 3 | 2 / 10 | 3 |

## Relation diagnostic

The fixed all-layer scorer won 18/24 longer-input fixture pairs. The same twelve previously frozen cases were tested at 384 and 512 WordPiece targets with repeated neutral padding. These diagnostics did not change the scorer or stop the user-requested retrieval experiment.

| Family | Strict wins |
|---|---:|
| antecedent | 6/8 |
| definition | 7/8 |
| exception | 5/8 |

## Checks, cost and limitations

- Five benchmark checks pass: source-aware core identity, exact core/citation preservation including Markdown hard-break spaces, global threshold ties and all/none behavior without quotas, deterministic random controls, real tokenizer membership, fallback behavior and all-keep ranking parity.
- Unpruned ordered hits, citations, text and scores reproduce the previous preview-window benchmark for every question, in both index compositions and both retrieval modes.
- New embedding usage: 14,740 inputs, 5,086,117 tokens, 65 requests, including the fresh drift audit and missing cosine-unit vectors.
- Attention: 1,240 model calls; 323.8s inside the model. Largest process RSS: 1978 MiB.
- Embedding costs include the initial attempt stopped before retrieval by the core-whitespace check. Its identical attention inputs and pinned scoring kernel were verified before reusing cached scores. A subsequent restart was interrupted by the user's threshold correction before any retrieval results were inspected; its partial, uncheckpointed inference time is excluded from model timing. It made no embedding calls.
- The selector is query-independent. Lower attention to the core need not mean a sentence is unhelpful to future questions. Fallbacks limit how much of the corpus this pilot can change.
- These results measure both ranking and the evidence remaining in the returned text. Removed evidence is not silently restored for grading.
- The structural companion is unchanged. No production API or default was changed.
- [Full results](2026-12-02-preview-prune.json) include domain metrics, seed ranges, retention, eligibility, source-cluster intervals, and artifact hashes.

## Reproduction

```powershell
node --test benchmarks/preview-prune-checks.mjs
node benchmarks/preview-prune-run.mjs development candidates
benchmarks/.cache/semantic-python/Scripts/python.exe benchmarks/preview-prune-report.py select benchmarks/.cache/preview-prune/cecd7f418421921b6975
node benchmarks/preview-prune-run.mjs development final
node benchmarks/preview-prune-run.mjs confirmation final
node benchmarks/preview-prune-run.mjs fresh final
node benchmarks/preview-prune-run.mjs holdout final
node benchmarks/preview-prune-run.mjs replication final
benchmarks/.cache/semantic-python/Scripts/python.exe benchmarks/preview-prune-report.py report benchmarks/.cache/preview-prune/cecd7f418421921b6975
```
