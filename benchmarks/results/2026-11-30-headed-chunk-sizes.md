# Larger chunk targets after authored scopes

**The larger reading ceiling helps substantially; increasing chunk targets beyond 512 does not give a consistent additional gain.** At a shared 1,024-token passage ceiling, 768 is essentially tied with 512. A 1,024-token target lowers the primary dense scores. With default reranking, semantic1024 gains a modest 0.34 percentage points of top-five coverage, with a lower first-hit point estimate and a regression in the shared replication pool. None of the larger chunk targets recovers additional heading-related losses beyond the unchanged-core reading-budget control.

The strongest general candidate from this comparison at the fixed semantic cutoff of 0.15 is **512-token cores with a 1,024-token passage ceiling**, if the additional displayed text is acceptable. This does not establish a new blocks default: its current 256-token target was not compared at the same larger reading ceiling. Runtime defaults remain unchanged. The [threshold follow-up](2026-11-30-headed-thresholds.md) tests whether jointly tuning semantic cutoff and size changes this picture.

[Protocol](../headed-chunk-sizes-protocol.json) · [Machine-readable results](2026-11-30-headed-chunk-sizes.json) · [Inspected cases](2026-11-30-headed-chunk-sizes-examples.json) · [Preceding scope comparison](2026-11-30-headed-scopes.md)

## Defaults and the comparison

The public `chunk` API still has these defaults **when `sizeUnit: 'tokens'` is selected**:

| Setting | Blocks | Semantic |
|---|---:|---:|
| Main chunk target | 256 | 512, following `maxPassageSize` when no explicit target is supplied |
| Additional blocks layout | None | 256 |
| Reading-passage ceiling | 512 | 512 |

Without token mode, limits use characters: blocks target 500 for plain text or 1,024 for structured formats, and semantic targets the 2,048-character passage ceiling. The `blocks512` label in the previous experiment was an explicit setting, not a changed default.

The previous scope change reduced dense top-five coverage for blocks512 from 92.66% to 91.11% and for semantic512 from 90.07% to 88.99%. First-passage evidence F1 improved, while complete first-hit coverage decreased. F1 describes evidence focus; it is a different outcome from covering an entire reference.

Larger chunk targets are capped by `maxPassageSize`. The experiment therefore compares targets **512, 768 and 1,024 at a shared 1,024-token passage ceiling**, and reuses the scoped 512/512 results. Keeping the 512-token chunk target while raising only the passage ceiling provides a control: its core geometry is identical, while reading windows and eligible index keys can change. The comparison between chunk targets at the same ceiling isolates the further effects of core size.

All profiles retain authored scopes, semantic cutoff 0.15, paragraph joining, the 256-token semantic companion, retrieval weights, overlap filtering and the top-five result limit. They use the same frozen scoped runtime, `text-embedding-3-small`, 1,536 dimensions, `cl100k_base`, source documents, queries, query vectors and accepted evidence alternatives. No production defaults or runtime algorithms were changed for this follow-up.

## Validation results without reranking

The primary comparison uses 2,126 validation questions and domain-macro averages. Sizes are tokens. The two 512/512 rows are reused references; all other rows are new runs.

| Strategy | Chunk / passage cap | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|---:|
| Blocks | 512 / 512 | 65.13 | 91.11 | 24.91 | 375 | 1,826 |
| Blocks | 512 / 1,024 | 72.08 | 94.87 | 22.94 | 664 | 3,049 |
| Blocks | 768 / 1,024 | 72.16 | 94.81 | 22.73 | 658 | 3,021 |
| Blocks | 1,024 / 1,024 | 68.48 | 93.65 | 21.90 | 657 | 2,907 |
| Semantic | 512 / 512 | 67.62 | 88.99 | 26.63 | 376 | 1,863 |
| Semantic | 512 / 1,024 | 74.71 | 95.21 | 23.48 | 667 | 3,122 |
| Semantic | 768 / 1,024 | 73.94 | 95.20 | 23.47 | 663 | 3,115 |
| Semantic | 1,024 / 1,024 | 74.36 | 94.67 | 23.24 | 663 | 3,107 |

At fixed 512-token cores, raising the passage ceiling adds **3.76 points** of blocks top-five coverage (paired 95% interval +2.30 to +5.08) and **6.22 points** for semantic (+4.54 to +9.32). First-hit coverage improves by 6.95 and 7.09 points. The cost is about 77% more tokens in the first passage, around 67% more across five hits, and lower evidence F1: −1.97 points for blocks and −3.15 for semantic. The logical embedding footprint is unchanged by this ceiling-only increase in these runs.

At the common 1,024-token passage ceiling, increasing the chunk target from 512 to 768 changes top-five coverage by **−0.07 points** for blocks (−0.97 to +0.91) and **−0.01** for semantic (−0.54 to +0.53). Increasing it to 1,024 changes coverage by **−1.22 points** for blocks (−4.19 to +0.31) and **−0.54** for semantic (−3.64 to +0.64). These top-five intervals are wide, but they do not establish an advantage from larger cores. Blocks1024 also loses 3.59 points of first-hit coverage (−6.09 to −1.36) and 1.04 points of evidence F1 (−1.77 to −0.23) against the matched 512-core control.

## Default retrieval with reranking

| Strategy | Chunk / passage cap | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens |
|---|---:|---:|---:|---:|---:|
| Blocks | 512 / 512 | 67.04 | 91.42 | 25.36 | 377 |
| Blocks | 512 / 1,024 | 75.06 | 94.70 | 23.46 | 663 |
| Blocks | 768 / 1,024 | 73.94 | 94.69 | 23.06 | 662 |
| Blocks | 1,024 / 1,024 | 70.57 | 94.82 | 22.49 | 661 |
| Semantic | 512 / 512 | 70.56 | 90.38 | 26.95 | 381 |
| Semantic | 512 / 1,024 | 78.59 | 94.83 | 24.11 | 672 |
| Semantic | 768 / 1,024 | 77.72 | 94.95 | 24.09 | 671 |
| Semantic | 1,024 / 1,024 | 77.80 | 95.17 | 24.09 | 671 |

The larger reading ceiling adds 3.27 points of top-five coverage for blocks and 4.45 for semantic with unchanged cores. Increasing cores further has smaller effects. Semantic1024 improves top-five coverage over semantic512 at the same ceiling by **0.34 points** (+0.01 to +0.74), gaining ten complete top fives and losing four. Its first-hit point estimate falls by 0.78 points (−2.08 to +0.42), while evidence F1 is nearly unchanged. The top-five gain comes from fiction and spoken meetings; the headed-source subset has no aggregate gain with reranking.

This is a modest reranked tradeoff, not a general win for larger semantic cores. Without reranking, the finance-domain drop of 5.56 points and a smaller papers decline outweigh gains in fiction and spoken meetings. The shared replication pool also loses coverage with default reranking, as shown below.

## Variation across pools

These are complete-five changes for **1,024-token cores versus 512-token cores**, both at the 1,024-token passage ceiling. Each cell is dense / default, in percentage points. Shared pools are separate sensitivity checks, not additional validation questions.

| Pool | Blocks1024 | Semantic1024 |
|---|---:|---:|
| Development, original | −1.57 / +3.09 | −0.05 / −0.03 |
| Confirmation, original | −2.67 / −0.91 | −1.73 / +0.03 |
| Fresh, original | +0.12 / +0.15 | −1.10 / 0.00 |
| Holdout, original | +0.48 / +1.48 | +1.20 / +1.38 |
| Replication, original | −5.58 / −2.37 | +0.33 / +0.22 |
| Fresh, shared | −0.12 / −0.28 | −1.10 / −0.04 |
| Holdout, shared | +0.91 / +1.10 | +0.29 / +0.49 |
| Replication, shared | −0.51 / +3.25 | +0.22 / −1.86 |

Two confirmation examples illustrate that changing core placement can help or hurt even with an unchanged reading ceiling. Both use semantic retrieval with default reranking:

- **Gain, `the-dwarfie-stone/4`:** a question about Snorro's inheritance has accepted evidence at positions 960–1006, with a shorter alternative ending at 993. With 512-token cores, the first passage begins at 1008 and none of the top five includes the evidence. With 1,024-token cores, the first passage starts at zero and covers it.
- **Loss, `the-sea-king-gift/3`:** evidence about winter accommodation is at positions 234–266. The 512-core run's first passage begins at 213 and includes it. The 1,024-core run's first passage begins at 379; all five results miss the evidence.

These are the first gain and loss in frozen source order for that split and scoring mode. Exact ranges and displayed-token counts are in the linked case record; the complete paired examples are retained in the benchmark cache.

## Does this repair the heading-related regressions?

Almost none are recovered, and larger cores add **no recovery beyond the passage-ceiling control**. Counts below concern only validation questions that were complete top-five hits before scope isolation and misses afterward at 512/512.

| Strategy / ranking | Previously lost questions | Recovered at 512 / 1,024 | Recovered at 768 / 1,024 | Recovered at 1,024 / 1,024 |
|---|---:|---:|---:|---:|
| Blocks, dense | 22 | 0 | 0 | 0 |
| Blocks, default | 28 | 1 | 1 | 1 |
| Semantic, dense | 17 | 1 | 1 | 1 |
| Semantic, default | 25 | 0 | 0 | 0 |

The overall coverage gains mostly occur on other questions. Increasing a size limit allows larger units **within** a content scope; it cannot combine short sections separated by the new rule. This is why a higher aggregate score should not be interpreted as fixing the original heading-isolation regression.

## Actual chunk sizes and embedding input

Semantic does produce many chunks below its target. At a 1,024-token target, **73.3% of semantic cores are below 512 tokens**, compared with 60.8% for blocks. The semantic median is 229 tokens, but the 95th percentile is 997: a larger maximum still permits some very large cores.

Counts cover all 315 documents. Semantic size statistics below describe its semantic layout only; the additional **8,404 structural cores** are identical at every target. Embedding input totals include both semantic layouts and boundary scoring, deduplicated within each document. They are logical input counts, independent of cache reuse and provider charges.

| Main layout / target | Core count | Mean tokens | Median tokens | 95th percentile | Cores below 512 | Total embedding input tokens |
|---|---:|---:|---:|---:|---:|---:|
| Blocks / 512 | 4,674 | 318 | 363 | 507 | 4,638 | 2,835,727 |
| Blocks / 768 | 3,635 | 409 | 391 | 761 | 2,088 | 2,902,949 |
| Blocks / 1,024 | 3,218 | 462 | 333.5 | 1,012 | 1,957 | 2,914,984 |
| Semantic / 512 | 5,520 | 269 | 256.5 | 506 | 5,484 | 6,664,583 |
| Semantic / 768 | 4,590 | 324 | 240 | 753 | 3,321 | 6,672,806 |
| Semantic / 1,024 | 4,201 | 354 | 229 | 997 | 3,079 | 6,654,246 |

Larger targets reduce the number of cores, without materially reducing semantic embedding input. A falling median at a larger cap does not imply that more tiny chunks were created: merging medium chunks into fewer large ones changes the distribution, while short authored sections remain separate.

For a 512-core / 1,024-passage trial, set both limits explicitly. In semantic mode, setting only `maxPassageSize: 1024` would also raise its default semantic chunk target to 1,024.

```js
{ sizeUnit: 'tokens', countTokens, maxChunkSize: 512, maxPassageSize: 1024 }
```

## Method and limits

The study covers 315 complete documents and 2,884 questions. Development contributes 758 questions. The validation aggregate contains 2,126 questions across 249 indexed documents, 239 of which have questions. Original pools are combined once per question; shared pools repeat the questions against more distractors and are reported separately. The splits have been used previously and are not blind validation.

Scores average questions within each domain, then weight the seven domains equally. Complete-five coverage requires the union of up to five returned passages to contain every position of one accepted reference alternative. Evidence F1 measures first-passage overlap using non-whitespace source positions. Passage lengths use model tokens. The primary pass disables reranking; the secondary pass uses the default BM25 blend and the same query text.

Paired 95% intervals use 2,000 source-cluster bootstrap samples within domains. They are descriptive and unadjusted across multiple comparisons. Every configuration was specified before the new runs; none was selected or retuned after viewing validation results.

These are retrieval results for one embedding model and token sizing. They do not establish generated-answer quality, character-mode behavior or a universal best size. The experiment fixes hit count and per-passage ceiling, not total delivered tokens. A larger passage ceiling can change index eligibility as well as displayed context, so its effect should not be attributed exclusively to showing more text.

All 315 sources pass the identical-core controls for a ceiling-only change in both strategies. The semantic companion is identical at every target. The runner validates every candidate passage's 1,024-token ceiling and canonical citation bounds, and the grader checks source hashes, questions, labels and reused checkpoints. The final comparison contains **50,436 new public-search evaluations** and **16,812 reused reference evaluations**, spanning original and shared pools and both ranking modes. Precomputation used **525 provider requests and 2,213,050 new embedding input tokens**. All three executions completed, and the final sequential run reused the independently completed replication checkpoints.

## Reproduction

With the existing corpus, embedding caches, frozen runtimes and the preceding study's `before` and `scoped` checkpoints:

```sh
node benchmarks/headed-scopes-freeze.mjs
node benchmarks/headed-scopes.mjs --study=chunk-sizes
python benchmarks/headed-chunk-sizes.py
```

Python requires NumPy. No new embedding tokens are permitted by default; `--new-tokens=N` provides an explicit per-process allowance. Fold names and `--strategy=blocks|semantic` narrow a run. Source geometry, passages, scores and execution logs are stored under `.cache/headed-chunk-sizes`; references are read directly from `.cache/headed-scopes`. The grader verifies the reused configurations and fingerprints, and stores paired examples in the new cache. [Benchmark guide](../README.md)
