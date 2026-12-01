# Semantic threshold and chunk size

**A 1,024-token semantic cap works better with threshold 0.05 than with 0.15 under default reranking, and becomes competitive with 512. It is not a consistent winner across ranking modes or search pools.** On 2,126 validation questions, its complete first-hit score rises from 77.80% to 78.49%, and first-hit evidence F1 from 24.09% to 24.42%. Both paired intervals exclude zero. Against the 512/0.15 reference, first-hit coverage is nearly tied (78.49% versus 78.59%), while top-five coverage improves from 94.83% to 95.23%. The shared replication pool still regresses.

Without reranking, 512/0.05 has the higher first-hit and top-five point estimates. Comparing the development-selected first-hit nominees at 512 and 1,024 does not establish a clear winner: their paired intervals include zero in both ranking modes. The results support 1,024/0.05 as a candidate for default-reranked retrieval, not a universal replacement. Production defaults remain unchanged.

[Protocol](../headed-thresholds-protocol.json) | [Machine-readable results](2026-11-30-headed-thresholds.json) | [Previous size comparison](2026-11-30-headed-chunk-sizes.md)

## Validation results

All nine configurations were fixed before validation. The passage ceiling is **1,024 tokens throughout**. The first-hit nominees are 512/0.05, 768/0.10 and 1,024/0.05; all 0.20 rows are the separate top-five nominees. The 0.15 rows are verified references.

### Without reranking

| Chunk cap | Threshold | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|---:|
| 512 | 0.05 | 74.87 | 95.27 | 23.64 | 666 | 3,121 |
| 512 | 0.15 | 74.71 | 95.21 | 23.48 | 667 | 3,122 |
| 512 | 0.20 | 74.13 | 94.38 | 23.25 | 668 | 3,129 |
| 768 | 0.10 | 74.68 | 95.18 | 23.59 | 661 | 3,104 |
| 768 | 0.15 | 73.94 | 95.20 | 23.47 | 663 | 3,115 |
| 768 | 0.20 | 74.19 | 95.13 | 23.25 | 665 | 3,112 |
| 1,024 | 0.05 | 74.70 | 94.78 | 23.49 | 661 | 3,105 |
| 1,024 | 0.15 | 74.36 | 94.67 | 23.24 | 663 | 3,107 |
| 1,024 | 0.20 | 74.02 | 95.16 | 23.17 | 665 | 3,111 |

### With default reranking

| Chunk cap | Threshold | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|---:|
| 512 | 0.05 | 77.90 | 95.01 | 24.31 | 669 | 3,144 |
| 512 | 0.15 | 78.59 | 94.83 | 24.11 | 672 | 3,151 |
| 512 | 0.20 | 76.91 | 94.85 | 23.88 | 672 | 3,158 |
| 768 | 0.10 | 77.64 | 95.02 | 24.08 | 668 | 3,129 |
| 768 | 0.15 | 77.72 | 94.95 | 24.09 | 671 | 3,140 |
| 768 | 0.20 | 78.33 | 94.93 | 23.93 | 671 | 3,149 |
| 1,024 | 0.05 | 78.49 | 95.23 | 24.42 | 668 | 3,123 |
| 1,024 | 0.15 | 77.80 | 95.17 | 24.09 | 671 | 3,132 |
| 1,024 | 0.20 | 77.81 | 95.04 | 24.01 | 671 | 3,153 |

### Paired differences

Values are percentage-point changes with descriptive 95% intervals. Positive differences favor the candidate. These are paired source-cluster intervals, not intervals inferred from independently rounded percentages.

| Candidate minus reference | Ranking | Complete first | Complete five | First evidence F1 |
|---|---|---:|---:|---:|
| 512/0.05 minus 512/0.15 | dense | +0.16 [-0.55, +0.89] | +0.06 [-0.02, +0.16] | +0.16 [-0.29, +0.67] |
| 512/0.05 minus 512/0.15 | default | -0.68 [-2.08, +0.69] | +0.18 [+0.00, +0.42] | +0.20 [-0.22, +0.69] |
| 768/0.10 minus 768/0.15 | dense | +0.74 [-0.51, +2.01] | -0.02 [-0.46, +0.37] | +0.12 [-0.27, +0.53] |
| 768/0.10 minus 768/0.15 | default | -0.08 [-2.12, +2.00] | +0.07 [-0.03, +0.26] | -0.01 [-0.41, +0.41] |
| 1024/0.05 minus 1024/0.15 | dense | +0.34 [-0.12, +0.87] | +0.11 [-0.09, +0.48] | +0.26 [-0.02, +0.61] |
| 1024/0.05 minus 1024/0.15 | default | +0.69 [+0.11, +1.49] | +0.06 [-0.07, +0.25] | +0.33 [+0.03, +0.75] |
| 1024/0.05 minus 512/0.15 | dense | -0.01 [-0.56, +0.52] | -0.43 [-3.47, +0.72] | +0.01 [-0.31, +0.38] |
| 1024/0.05 minus 512/0.15 | default | -0.09 [-1.43, +1.19] | +0.40 [+0.02, +0.84] | +0.31 [-0.02, +0.74] |
| 1024/0.05 minus 512/0.05 | dense | -0.17 [-1.04, +0.56] | -0.49 [-3.51, +0.66] | -0.14 [-0.59, +0.20] |
| 1024/0.05 minus 512/0.05 | default | +0.59 [-0.34, +1.62] | +0.23 [-0.15, +0.67] | +0.11 [-0.31, +0.52] |
| 1024/0.20 minus 1024/0.15 | dense | -0.34 [-1.13, +0.54] | +0.50 [-0.64, +3.59] | -0.06 [-0.40, +0.27] |
| 1024/0.20 minus 1024/0.15 | default | +0.01 [-0.87, +0.99] | -0.13 [-0.58, +0.29] | -0.08 [-0.43, +0.31] |

At 1,024, lowering the threshold improves the default-reranked first result: **+0.69 points** of complete coverage (95% interval +0.11 to +1.49), gaining ten complete first hits and losing five. Its evidence F1 increases by **0.33 points** (+0.03 to +0.75), with about three fewer displayed tokens. The same cutoff change at 512 has an uncertain first-hit effect and a lower default-reranked point estimate. A useful threshold therefore depends on the chunk target and ranking mode.

Against the unchanged 512/0.15 reference, 1,024/0.05 gains **0.40 points** of default-reranked top-five coverage (+0.02 to +0.84), while first-hit coverage changes by **-0.09 points** (-1.43 to +1.19). Against the tuned 512/0.05 nominee, the corresponding changes are **+0.23** (-0.15 to +0.67) and **+0.59** (-0.34 to +1.62): neither is decisive.

The 0.20 top-five nominees do not establish a robust advantage. At 1,024, the dense top-five point estimate improves over 0.15, but its interval is wide and first-hit coverage falls. At 512 it lowers both dense point estimates and default-reranked first hits. Do not choose a new default just because one rounded aggregate is highest.

## Pool and domain variation

The table compares **1,024/0.05 minus 512/0.15**. Each cell is **complete first / complete five**, in percentage points. Shared pools repeat the questions against more distractors; they are excluded from the validation aggregate.

| Pool | Without reranking | Default reranking |
|---|---:|---:|
| confirmation | -0.48 / -1.81 | +1.23 / +0.09 |
| fresh | -0.29 / -0.04 | -1.27 / +0.04 |
| holdout | +0.54 / +1.29 | +0.37 / +1.28 |
| replication | +0.11 / +0.22 | +2.08 / +0.11 |
| shared-fresh | -0.41 / +0.00 | -0.55 / -0.29 |
| shared-holdout | -0.16 / +2.55 | +0.36 / +0.40 |
| shared-replication | +0.00 / +0.83 | -0.11 / -1.97 |

The default-reranked top-five gain in the combined original pools comes mainly from spoken meetings, with smaller fiction and government gains. The shared replication pool loses **1.97 points** of top-five coverage relative to 512/0.15. It is tied with 512/0.05 in that pool, because the lower threshold also changes the smaller-cap results. Without reranking, the finance-domain decline of 5.56 points against either 512 setting offsets gains in spoken meetings. Domain-macro weighting means a gain in the aggregate need not correspond to more raw successful questions.

The native-heading subset still loses dense top-five coverage against 512/0.15 (3.26 points); default reranking changes it by +0.16 points. Headless sources change by +0.62 dense and +0.45 default. These subset averages have their own domain weights and should not be combined by raw question counts.

### Does threshold tuning recover the earlier scope losses?

Only minimally. Of the **17** dense top-five hits lost after adding strict authored scopes at 512/512, every tested finalist and reference recovers **one**. Of the **25** default-reranked losses, the three 0.15 references recover none; 512/0.05 and 1,024/0.05 recover one each, as do the 0.20 candidates. Thus the new cutoffs recover only one additional default-reranked question. They still cannot merge across authored scopes.

## Actual sizes and embedding input

Counts cover all 315 documents. These size statistics describe the semantic layout; the additional **8,404 structural cores are identical in every setting**. Logical embedding input includes semantic boundary scoring and both layouts, deduplicated within each document. It is distinct from newly billed provider tokens.

| Chunk cap / threshold | Semantic cores | Mean tokens | Median tokens | 95th percentile | Below 512 tokens | Logical embedding tokens |
|---|---:|---:|---:|---:|---:|---:|
| 512/0.05 | 4,665 | 319 | 364 | 507 | 4,626 | 6,631,404 |
| 512/0.15 | 5,520 | 269 | 256.5 | 506 | 5,484 | 6,664,583 |
| 512/0.20 | 7,416 | 201 | 156 | 494 | 7,395 | 6,699,294 |
| 768/0.10 | 3,868 | 384 | 333 | 760 | 2,401 | 6,643,978 |
| 768/0.15 | 4,590 | 324 | 240 | 753 | 3,321 | 6,672,806 |
| 768/0.20 | 6,659 | 223 | 148 | 714 | 5,751 | 6,719,062 |
| 1024/0.05 | 3,243 | 458 | 328 | 1012 | 1,983 | 6,605,877 |
| 1024/0.15 | 4,201 | 354 | 229 | 997 | 3,079 | 6,654,246 |
| 1024/0.20 | 6,389 | 233 | 143 | 835.6 | 5,546 | 6,710,344 |

At 1,024/0.05, **61.1% of semantic cores remain below 512 tokens**. The mean is 458 tokens, the median 328 and the 95th percentile 1,012. Lowering the threshold from 0.15 reduces its semantic core count by 22.8%, while reducing logical embedding input by less than 1%. A larger maximum plus a lower cutoff produces fewer, larger semantic groups; it does not materially reduce the total embedding footprint in this combined index.

## First results from the preceding size comparison

All rows below use a 1,024-token passage ceiling. Semantic uses threshold 0.15. These are the same 2,126 validation questions and domain-macro averages as in the threshold comparison.

| Profile | Complete first, dense (%) | First evidence F1, dense (%) | Complete first, default (%) | First evidence F1, default (%) |
|---|---:|---:|---:|---:|
| blocks512 | 72.08 | 22.94 | 75.06 | 23.46 |
| blocks768 | 72.16 | 22.73 | 73.94 | 23.06 |
| blocks1024 | 68.48 | 21.90 | 70.57 | 22.49 |
| semantic512 | 74.71 | 23.48 | 78.59 | 24.11 |
| semantic768 | 73.94 | 23.47 | 77.72 | 24.09 |
| semantic1024 | 74.36 | 23.24 | 77.80 | 24.09 |

The 512-versus-768 first-hit differences are uncertain. For blocks, the 768-minus-512 delta is +0.09 percentage points with dense retrieval (95% interval -2.16 to +2.51), and -1.12 with default reranking (-3.01 to +1.06). For semantic it is -0.76 dense (-2.13 to +0.55), and -0.87 default (-2.14 to +0.38). These first-hit results give more context than the almost equal top-five scores, but do not establish a clear 512-versus-768 winner.

## Development selection

The sweep varies `similarityThreshold` across **0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.40 and 0.55**, at semantic chunk targets **512, 768 and 1,024 tokens**. Every setting uses the same 1,024-token reading-passage ceiling, authored merge scopes, paragraph joining, retrieval weights and 256-token structural companion. The runtime and production defaults are unchanged.

Higher thresholds introduce more semantic cuts. The existing paragraph-seam pass can recombine some small pieces within the chunk budget; it is held fixed. A large maximum permits large chunks but does not require them. At threshold 0.55, the development semantic layout has approximately 5,200 chunks with a 29-token median at all three caps. Increasing the cap has little effect when semantic cuts dominate.

Candidate selection uses the 758 development questions with reranking disabled. For each size, choose one non-default threshold by complete first-hit coverage, then top-five coverage, then first-hit evidence F1. Choose another from the remaining non-default thresholds by top-five coverage, then first-hit coverage, then F1. Each filtering step treats differences within 0.15 percentage points as near ties; the final tie favors shorter first passages, proximity to 0.15, then the lower threshold. Always retain the 0.15 incumbent.

| Chunk target | First-hit finalist | Other top-five finalist | Incumbent |
|---|---:|---:|---:|
| 512 | 0.05 | 0.20 | 0.15 |
| 768 | 0.10 | 0.20 | 0.15 |
| 1,024 | 0.05 | 0.20 | 0.15 |

Selection does not mean a finalist outperforms the incumbent. In particular, at 512 the incumbent has the best development top-five score. At 1,024 the 0.05 first-hit nominee also has the highest top-five score; 0.20 is the next candidate selected by the frozen rule. These choices were saved before running any new validation configuration.

The full development curve below reports **complete first / complete five**, as percentages. Evidence F1, reading lengths and layout distributions for all 24 settings are in the JSON report. Development is used for selection and is excluded from the validation aggregate.

| Threshold | 512 tokens | 768 tokens | 1,024 tokens |
|---|---:|---:|---:|
| 0.05 | 67.21 / 87.10 | 66.59 / 87.08 | 66.61 / 87.67 |
| 0.10 | 66.61 / 87.10 | 66.61 / 87.05 | 66.64 / 87.08 |
| 0.15 | 66.56 / 87.70 | 65.99 / 87.10 | 65.94 / 87.65 |
| 0.20 | 63.99 / 87.57 | 64.59 / 87.65 | 64.70 / 87.57 |
| 0.25 | 63.94 / 87.03 | 63.18 / 87.08 | 63.24 / 87.11 |
| 0.30 | 62.87 / 83.86 | 62.81 / 83.89 | 62.79 / 83.84 |
| 0.40 | 61.99 / 80.25 | 61.96 / 82.63 | 61.96 / 82.63 |
| 0.55 | 62.70 / 85.01 | 62.70 / 85.01 | 62.70 / 85.01 |

## Inspected first-hit changes

These are the first gain and loss in frozen confirmation order for the **1,024-token first-hit finalist, threshold 0.05, versus 0.15**, without reranking. Exact canonical ranges and all five passage lengths are in the [case record](2026-11-30-headed-thresholds-examples.json); full passage text is retained in the cache.

- **Gain, `how-molo-stole-the-lovely-rose-red/18`:** the evidence explaining why Tsui told the prince the full story is at positions 6236-6267. At 0.15, the first result ends at 4536 and misses it. At 0.05, the first result covers the reference; its 998 tokens are slightly fewer than the former first result's 1,014.
- **Loss, `the-dwarfie-stone/4`:** Snorro's inheritance is supported at 960-1006, with a shorter accepted alternative ending at 993. The 0.15 first result covers it in 1,011 tokens. The 0.05 first result starts at 1008 and misses both alternatives, despite containing 999 tokens. This is the same question that the preceding study recovered by increasing the semantic cap from 512 to 1,024 at threshold 0.15.

The cutoff changes core placement and ranking even when displayed passage lengths are similar. Fewer semantic cuts can help one first hit and hurt another.

## Method and reproducibility

The corpus, question vectors and accepted citation alternatives are unchanged: 315 complete documents and 2,884 questions. Validation combines the four original non-development splits once, for 2,126 questions across 249 indexed documents, 239 of which have questions. Shared fresh, holdout and replication pools are separate sensitivity checks. These splits have been used in previous studies and are not blind validation.

Scores average questions within each domain and weight seven domains equally. Complete first-hit coverage requires every non-whitespace source position of one accepted reference alternative in the first result. Complete-five coverage allows the union of up to five results. First-hit evidence F1 also penalizes unrelated text. Reading lengths count `cl100k_base` tokens. The encoder remains `text-embedding-3-small` with 1,536 dimensions. Default BM25 reranking is evaluated separately with the original query text; finalists were selected on dense results.

Paired 95% intervals use 2,000 source-cluster bootstrap samples within domains, seed 20261129. Intervals are descriptive and unadjusted across comparisons. The study fixes the number of results and per-passage ceiling, not total displayed tokens. It measures retrieval with one encoder and token sizing, not generated-answer quality or character-mode behavior. It tests the listed thresholds, not a continuous optimum.

The first parallel precomputation exposed differing embedding bytes for 111 shared source/input keys. All its development checkpoints were archived and replaced by a replay with new embedding requests disabled, before selection. The verified 24-setting development matrix passes 301,738 repeated-vector comparisons. Validation runs all configurations for each fold in one process so shared inputs use one replay bank. Historical 0.15 references are rebuilt and must reproduce their earlier core geometry, every candidate passage and returned ranking exactly. The scorer also checks source and question identity, accepted labels, protocol and runtime hashes, and identical structural companion cores. The runner checks canonical citation bounds and chunk/passage token ceilings.

All final checks passed, including **677,211 shared-vector comparisons** across the nine selected/reference configurations and five folds. These include a subset of the development checks above and are not additive as distinct inputs. All fifteen historical references (three sizes across five folds) reproduce their earlier results exactly. The evaluated matrix contains **73,176 new-configuration public searches** and **25,218 reference replay searches**, including original/shared pools and both ranking modes. Precomputation and validation used **744 provider requests and 1,469,706 new embedding input tokens**; the subsequent development replay used zero. All execution records completed.

## Reproduction

Prepare the frozen scope runtimes, original corpus, embedding caches and earlier scope/size-study checkpoints as described in the [benchmark guide](../README.md), then run:

```sh
node benchmarks/headed-scopes.mjs --study=thresholds development --verify-references
python benchmarks/headed-thresholds.py select
node benchmarks/headed-scopes.mjs --study=thresholds confirmation fresh holdout replication --selected --verify-references
python benchmarks/headed-thresholds.py report
```

Python requires NumPy. New embedding requests are disabled by default; supply an explicit `--new-tokens=N` allowance for a cold cache. Run all configurations of a fold in one process while filling the cache. Frozen selection, checkpoints, full paired examples and provider-usage logs live under `.cache/headed-thresholds`. The reference results come from `.cache/headed-chunk-sizes`; their matching replay checkpoints also participate in the vector audit.
