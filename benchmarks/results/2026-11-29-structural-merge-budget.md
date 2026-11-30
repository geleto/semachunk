# Structural merge budget versus one chunk budget

**Recommendation: keep the current defaults and `maxStructuralMergeSize` option.** The extra limit is inactive for default 256-token blocks, but it has measurable effects at larger budgets. Removing it produces fewer, larger cores; ordinary blocks gain some top-five evidence coverage while losing first-passage focus. Semantic retrieval loses top-five coverage before reranking. Default reranking makes the pooled semantic results similar, but some validation pools still regress and the index requires more embedding input.

This supports treating the limit as a useful size heuristic. Both alternatives use the same hierarchy, whole-sibling grouping and immediate-parent restrictions; the experiment changes the size accepted for structural groups. It does not establish semantic boundaries or test a different traversal.

[Frozen protocol](../structural-merge-budget-protocol.json) · [Machine-readable results, domain breakdowns and intervals](2026-11-29-structural-merge-budget.json)

A subsequent [merge-size sweep](2026-11-30-structural-merge-sizes.md) tests limits between 128 and 512 at a fixed chunk budget, including the 192-token alternative for more focused semantic passages.

We ran eight configurations on 315 complete documents and 2,884 saved questions. Development used 758 questions. Validation used 2,126 questions and 249 indexed documents; 239 of those documents have questions, and the others remain available as retrieval candidates. The domains are fiction, spoken meetings, research papers, government services, board meetings, finance and software FAQs. These are previously used benchmark splits, not new blind data.

For each chunk budget, the comparison is `maxStructuralMergeSize: 256` versus `Infinity`. The latter removes the additional structural cap while retaining the chunk ceiling. Both retain `maxPassageSize: 512`, the current reader and overlap filtering. Semantic retains its existing 256-token blocks companion, cutoff 0.15, paragraph joins and scoring weights. All configurations use `text-embedding-3-small`, 1,536 dimensions and `cl100k_base`. Identical inputs reuse cached vectors; missing inputs were embedded with the same configured model under bounded precomputation allowances.

## Controlled chunking comparison

The primary comparison uses `rerank: false`. Values below are **256-token structural cap → one chunk budget**, on the original validation pools. Percentages average questions within each domain, then give the seven domains equal weight. Complete-five coverage requires the union of up to five returned passages to contain all evidence from at least one accepted reference alternative. Evidence F1 measures the overlap between the first passage and the annotated evidence using non-whitespace source positions; it is a focus measure, not generated-answer quality.

| Strategy / chunk budget | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first-passage tokens |
|---|---:|---:|---:|---:|
| Blocks / 256 | 69.55 → 69.55 | 90.85 → 90.85 | 22.72 → 22.72 | 398 → 398 |
| Blocks / 384 | 69.91 → 68.82 | 91.21 → 92.56 | 22.53 → 21.01 | 398 → 412 |
| Blocks / 512 | 69.90 → 67.60 | 91.36 → 92.66 | 22.34 → 18.56 | 398 → 442 |
| Semantic / 512, with blocks companion | 69.41 → 69.72 | 92.10 → 90.07 | 23.13 → 23.42 | 398 → 398 |

For blocks at 512, removing the cap changes first-hit coverage by **−2.30 percentage points** (paired 95% interval −5.20 to +0.26), top-five coverage by **+1.31 points** (+0.35 to +2.25), and first-passage F1 by **−3.78 points** (−5.22 to −2.30). The first-hit estimate is uncertain; the longer passages and reduced evidence focus are clearer effects.

For semantic, removing the cap changes top-five coverage by **−2.03 points** (−5.29 to −0.40). The point estimate is negative in each original validation split: confirmation −1.75, fresh −1.55, holdout −4.38 and replication −3.33 points. First-hit coverage, first-passage F1 and mean first-passage length remain close.

Intervals use 2,000 paired source-cluster bootstrap samples within domain, with all of a source's questions kept together and the search pools fixed. They are descriptive, unadjusted intervals across reused data and multiple comparisons.

## Current default retrieval, including reranking

The second pass uses the current default BM25 blend and supplies the original query text. The same configurations and reading budgets are retained.

| Strategy / chunk budget | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first-passage tokens |
|---|---:|---:|---:|---:|
| Blocks / 256 | 72.52 → 72.52 | 91.51 → 91.51 | 23.85 → 23.85 | 400 → 400 |
| Blocks / 384 | 71.64 → 70.98 | 91.43 → 92.52 | 23.47 → 21.94 | 399 → 414 |
| Blocks / 512 | 71.40 → 69.16 | 91.88 → 93.62 | 23.12 → 18.82 | 399 → 445 |
| Semantic / 512, with blocks companion | 71.67 → 72.45 | 91.96 → 92.02 | 23.65 → 23.78 | 399 → 403 |

The development-only rule selected **blocks with one 512-token budget** from 256, 384 and 512. That choice was frozen before validation scores were inspected. Against the existing default blocks256 configuration, it changes validation first-hit coverage by −3.36 points (−7.46 to −0.82), top-five coverage by +2.11 points (+0.21 to +5.26), and evidence F1 by −5.02 points. Its development advantage did not turn into an improvement on both coverage measures. The 384-token results remain a reported comparison, not a replacement nominee selected after seeing validation.

Semantic's pooled default top-five difference is only **+0.05 points**, with an interval of −0.94 to +1.04. This aggregate hides variation between pools. The following differences are one budget minus the separate cap:

| Validation pool | Blocks512: complete-five change with default reranking | Semantic: complete-five change with default reranking |
|---|---:|---:|
| Confirmation, original pools | +3.40 pp | +2.19 pp |
| Fresh, original pools | +1.39 pp | −0.33 pp |
| Holdout, original pools | +0.34 pp | −0.65 pp |
| Replication, original pools | −1.03 pp | −2.74 pp |
| Fresh, all sources together | −0.51 pp | −0.22 pp |
| Holdout, all sources together | +1.62 pp | −2.38 pp |
| Replication, all sources together | −2.04 pp | −3.53 pp |

The semantic intervals are −7.02 to −0.29 points for original-pool replication, −4.45 to −0.37 for shared holdout, and −11.27 to +3.11 for shared replication. The last estimate is particularly uncertain. Shared pools repeat the same questions against more distractors; they are reported separately and are never pooled with the original-pool validation score.

Two inspected cases illustrate the trade-off under default reranking:

- **A gain for one-budget blocks:** `happy-hunter-skillful-fisher/66`, about why Ryn Jin would welcome the Happy Hunter. The capped blocks512 run missed the annotated evidence at source positions 14654–14700 in all five hits. The one-budget run included it in the first passage, spanning 12844–14860.
- **A loss for one-budget semantic:** `strong-desire-and-the-red-sorcerer/7`, asking why Strong Desire despaired, in shared replication. The first passage was identical in both runs. The capped run's fifth passage covered the required positions 2126–2180; none of the one-budget run's five passages did. Its second passage began at 2183, just after the evidence. The five passages contained 2,495 and 2,509 tokens respectively.

## Fragmentation and index footprint

These counts cover all 315 documents, including development. Embedding keys are deduplicated within each document and then summed. Token counts describe logical embedding input, independent of cache hits and provider charges. Semantic chunk counts include both layouts.

| Configuration | Core count, cap → single | Index embedding keys, cap → single | Index embedding input tokens, cap → single |
|---|---:|---:|---:|
| Blocks / 256 | 8,055 → 8,055 | 27,339 → 27,339 | 2,522,109 → 2,522,109 |
| Blocks / 384 | 7,751 → 5,283 | 27,034 → 25,841 | 2,522,292 → 2,744,297 |
| Blocks / 512 | 7,636 → 3,899 | 26,921 → 24,907 | 2,521,972 → 2,846,929 |
| Semantic / 512, with blocks companion | 16,445 → 12,904 | 32,084 → 33,589 | 4,237,093 → 5,149,458 |

For blocks512, one budget reduces core count by 48.9% and cores shorter than 64 tokens from 502 to 92. It reduces embedding-key count by 7.5%, while increasing embedding input tokens by 12.9%. Larger cores also change which paragraphs receive separate retrieval keys.

For semantic, one budget reduces total core count by 21.5%, while increasing index embedding keys by 4.7% and their input tokens by 21.5%. Including the embeddings needed to determine semantic boundaries, total input rises from 5,831,823 to 6,772,581 tokens, an increase of 16.1%.

The extra cap therefore has a useful role beyond controlling fragment count: it allows larger individual paragraphs while limiting larger structural combinations. A single budget remains an available trade-off through `maxStructuralMergeSize: Infinity`; these results do not support replacing the current defaults unconditionally.

## Verification and reproduction

The experiment completed **67,248 public-API searches**. At blocks256, every tested core and every returned top-five passage list was identical between treatments, including text and source citations. Every candidate passage was checked against the 512-token reading ceiling and canonical source bounds. Frozen embedding matrices were checked against their hashes. On replication, **2,936 complete top-five lists** for the existing blocks and semantic configurations matched the earlier baseline exactly, including text, citations and token counts, in both ranking modes and both pool types.

This study scores `passage.text`; optional introduction metadata and direct node lookup behavior are outside the comparison. It does not establish results for other embedding models, character budgets, JSON-specific workloads, semantic coherence judgements or generated answers. Semantic's chunk budget and scoring settings were held at their current values rather than separately retuned.

With the existing frozen corpus and embedding caches, run:

```sh
node benchmarks/structural-merge-budget.mjs development
python benchmarks/structural-merge-budget.py select
node benchmarks/structural-merge-budget.mjs confirmation fresh holdout replication
python benchmarks/structural-merge-budget.py report
```

Python requires NumPy; this workspace's existing interpreter is `benchmarks/.cache/semantic-python/Scripts/python.exe`. The runner defaults to zero new embedding tokens. To rebuild missing vectors intentionally, pass an explicit allowance such as `--new-tokens=1000000`; completed configurations and provider batches are reusable after an interruption. [Runner and cache details](../README.md)

The source implementation fingerprint is `70dc75ef614fa28273e1f6c6b58ad2c92786b9aec4436356c83ac6f29232acb2`. The comparison adds benchmark artifacts and makes no further production changes beyond the preceding API renames.
