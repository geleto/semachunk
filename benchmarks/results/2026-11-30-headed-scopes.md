# Authored merge scopes: before and after

**Strict scopes produce more focused passages, but lower complete-evidence coverage on this corpus.** The requested rule is implemented: structural and semantic chunks cannot merge separate headed sections or explicit HTML section/article scopes. At matched budgets, first-passage evidence F1 rises and passages get shorter. Complete first-hit and top-five coverage fall. This is a measurable tradeoff, not an overall retrieval improvement.

[Frozen protocol](../headed-scopes-protocol.json) · [Full scores, domain breakdowns and intervals](2026-11-30-headed-scopes.json) · [Inspected cases](2026-11-30-headed-scopes-examples.json)

A [larger-chunk follow-up](2026-11-30-headed-chunk-sizes.md) tests 768 and 1,024-token targets with a matched larger reading ceiling, retaining the 512-token chunk control.

## Implemented behavior

- Markdown ATX and Setext headings establish sections until the next heading of equal or higher rank, within their enclosing container. Recognized plain-text headings use the same merge rule.
- HTML headings form a local outline inside their enclosing container. Explicit `<section>` and `<article>` elements retain ownership even with one child or no heading. A heading-only section cannot absorb following outside text.
- Whole siblings may merge only within the same immediate parent and content scope. A fitting ancestor containing several scopes must descend. An introduction's paragraphs can merge; its headed subsections stay separate. A title without introductory prose may accompany its first subsection.
- Semantic scoring and paragraph seam joins cannot cross these scopes. Ordinary lists, quotations, code and tables retain their hierarchy without becoming additional scopes merely because of their block type. Plain `<div>` wrappers remain transparent.
- HTML packing still recognizes headings inside preserved containers. Existing JSON record protection and retrieval-only `sectionRanges` remain unchanged. No new public size or scope setting is introduced.

The comparison includes an **ownership-only** arm: the parser fixes, including local outlines inside Markdown containers, with the former unrestricted structural merging. This separates parser ownership and its retrieval effects from strict scope isolation.

## Matched comparison

Nine configurations cover three runtimes and three profiles: blocks256, blocks512, and semantic512 with its 256-token structural companion. Before is commit `6109b95`, after the one-budget and inline-formatting changes. Ownership-only and scoped runtimes are reconstructed with the checked-in patches and verified source fingerprints.

All configurations retain `maxPassageSize: 512`, the same reader, overlap filtering, top-five limit, semantic cutoff 0.15, paragraph joins and index scoring settings. They use `text-embedding-3-small`, 1,536 dimensions and `cl100k_base`. Questions, query vectors, source text and accepted evidence alternatives are fixed. No chunk size or cutoff was selected from these results.

The corpus contains 315 complete documents and 2,884 questions across fiction, spoken meetings, papers, government services, board meetings, finance and software FAQs. Development has 758 questions. The reported validation aggregate uses 2,126 questions across 249 indexed documents, including 239 question-bearing sources. These are reused benchmark splits, not new blind data.

Percentages below first average questions within each domain, then give the seven domains equal weight. Complete-five coverage means that the union of up to five returned passages contains every cited position in at least one accepted reference. First-passage evidence F1 measures overlap with those positions, excluding whitespace. It measures evidence focus, not generated-answer quality.

### Primary comparison: reranking disabled

Values are **before → scoped** on the original validation pools.

| Profile / chunk tokens | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| Blocks / 256 | 69.55 → 67.66 | 90.85 → 89.78 | 22.72 → 26.24 | 398 → 378 | 1,933 → 1,850 |
| Blocks / 512 | 67.60 → 65.13 | 92.66 → 91.11 | 18.56 → 24.91 | 442 → 375 | 2,113 → 1,826 |
| Semantic / 512, both layouts | 69.72 → 67.62 | 90.07 → 88.99 | 23.42 → 26.63 | 398 → 376 | 1,974 → 1,863 |

The paired top-five changes are −1.07 percentage points for blocks256 (95% interval −2.22 to −0.14), −1.55 for blocks512 (−2.78 to −0.58), and −1.08 for semantic (−2.32 to −0.16). The corresponding F1 improvements are +3.52 points (+2.39 to +4.77), +6.35 (+4.72 to +7.98), and +3.21 (+2.11 to +4.41).

Intervals use 2,000 paired source-cluster bootstrap samples within domains. All questions from a source stay together and search pools remain fixed. These are descriptive, unadjusted intervals across reused data and multiple comparisons.

### Default retrieval, including reranking

The second pass uses the default BM25 blend with the original query text.

| Profile / chunk tokens | Complete first (%) | Complete five (%) | First evidence F1 (%) | Mean first tokens | Mean five tokens |
|---|---:|---:|---:|---:|---:|
| Blocks / 256 | 72.52 → 70.14 | 91.51 → 89.86 | 23.85 → 26.95 | 400 → 382 | 1,945 → 1,867 |
| Blocks / 512 | 69.16 → 67.04 | 93.62 → 91.42 | 18.82 → 25.36 | 445 → 377 | 2,125 → 1,838 |
| Semantic / 512, both layouts | 72.45 → 70.56 | 92.02 → 90.38 | 23.78 → 26.95 | 403 → 381 | 1,984 → 1,870 |

Default reranking does not reverse the tradeoff. Top-five changes are −1.65 points for blocks256 (−3.16 to −0.30), −2.20 for blocks512 (−3.51 to −1.00), and −1.64 for semantic (−3.28 to −0.22). In unweighted question counts, blocks256 gains three complete top fives and loses 23; blocks512 gains one and loses 28; semantic gains five and loses 25.

## Separating ownership from the merge rule

The ownership fixes alone affect both core geometry and retrieval metadata. They improve focus while already losing some coverage. Strict isolation adds a further loss; the full effect cannot be attributed solely to the parser fixes.

| Profile | Dense complete five: before / ownership / scoped (%) | Default complete five: before / ownership / scoped (%) |
|---|---:|---:|
| Blocks256 | 90.85 / 90.27 / 89.78 | 91.51 / 90.76 / 89.86 |
| Blocks512 | 92.66 / 92.25 / 91.11 | 93.62 / 92.88 / 91.42 |
| Semantic512 | 90.07 / 89.49 / 88.99 | 92.02 / 91.68 / 90.38 |

Against ownership-only, strict isolation changes dense top-five coverage by −0.49 points for blocks256, −1.14 for blocks512, and −0.50 for semantic. Under default reranking the changes are −0.90, −1.45 and −1.30 points. The semantic dense interval includes zero (−1.19 to +0.05); its default interval is −2.68 to −0.29.

There are 444 validation questions from 102 sources with native headings. Within this subset, dense top-five coverage falls by 2.03, 2.90 and 2.03 points respectively; default coverage falls by 3.14, 4.13 and 3.08 points. The 1,682 questions from 137 sources without native headings have unchanged aggregate scores. These subset aggregates average only the domains represented in each subset; they should not be averaged together to reconstruct the overall macro score.

All 169 headless non-HTML documents retain identical core geometry at every profile: 507 source/profile checks. Flattened text's external `sectionRanges` were not converted into new chunk boundaries. HTML changes are strongest in the confirmation government's service pages; HTML is present only in development and confirmation. Unheaded container ownership and headed plain text are covered by deterministic fixtures, not a separate retrieval corpus.

## Variation between search pools

Below are complete-five changes, before → scoped, in percentage points. Each cell is **dense / default**. Shared pools repeat the same questions against all sources in a fold; they are kept separate from the validation aggregate.

| Pool | Blocks256 | Blocks512 | Semantic512 |
|---|---:|---:|---:|
| Development, original | −0.61 / −0.92 | −4.66 / −5.07 | −0.92 / −1.80 |
| Confirmation, original | −1.08 / −1.72 | −1.96 / −2.50 | −1.18 / −1.54 |
| Fresh, original | −0.26 / −0.26 | −0.51 / −0.51 | −0.26 / −0.51 |
| Holdout, original | 0.00 / 0.00 | +0.54 / −0.54 | +0.54 / −0.54 |
| Replication, original | 0.00 / 0.00 | −0.72 / −0.72 | 0.00 / 0.00 |
| Fresh, shared | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 |
| Holdout, shared | +0.54 / +0.54 | +2.15 / −0.54 | 0.00 / 0.00 |
| Replication, shared | −0.72 / −0.72 | +1.45 / −0.72 | 0.00 / 0.00 |

Two checked Markdown cases show why the effect varies. In both cases ownership-only and before have identical results, so they isolate the merge rule:

- **Gain: `pandoc/pandoc-37`, blocks512 with default reranking.** A PDF-conversion question initially retrieves an unrelated 347-token answer first; the required evidence is in a 496-token second hit. Scoping puts the correct 43-token FAQ answer first, covering canonical positions 4098–4222. First-passage evidence F1 rises from zero to 81.45%.
- **Loss: `poetry/poetry-13`, blocks512 without reranking.** A question about upper dependency-version bounds initially receives its required evidence at positions 2512–3796 in the third hit. After scoping, three pieces of the former first passage occupy separate top-five slots. The answer section drops out entirely. Total displayed text falls from 1,907 to 974 tokens, but complete-five coverage changes from a hit to a miss.

Smaller, structurally cleaner pieces can improve ranking for a specific question while competing for limited result slots on another. A heading is evidence of document organization; it does not guarantee an independent answer unit.

## Fragmentation and embedding footprint

Counts cover all 315 documents. Embedding tokens describe logical input deduplicated within each document, independent of cache hits and provider charges. Semantic core counts include both layouts.

| Profile | Core count: before → scoped | Cores below 64 tokens | Index embedding tokens | All embedding tokens, including boundary scoring |
|---|---:|---:|---:|---:|
| Blocks256 | 8,055 → 8,404 | 530 → 789 | 2,522,109 → 2,512,176 | 2,522,109 → 2,512,176 |
| Blocks512 | 3,899 → 4,674 | 92 → 413 | 2,846,929 → 2,835,727 | 2,846,929 → 2,835,727 |
| Semantic512 | 12,904 → 13,924 | 1,063 → 1,619 | 5,149,458 → 5,067,850 | 6,772,552 → 6,664,583 |

Core counts increase by 4.3%, 19.9% and 7.9% respectively. Actual core geometry changes in 116, 144 and 142 sources. The small reduction in embedding input does not establish a runtime speedup; this study did not isolate execution time from cache or parallel-run effects.

## Verification, limits and reproduction

The final comparison contains 75,654 public-API searches. The runner checks every candidate reading passage against the 512-token ceiling and canonical source bounds, and validates frozen vector matrices against their hashes. The grader verifies identical sources, question text, labels and evidence alternatives across arms. The complete study, including preliminary correctness runs, used nine provider requests and 680 new embedding input tokens; the final reruns reused those vectors.

TypeScript and all 197 tests pass. Chromium and Firefox window/worker checks match Node. Regression cases cover a fitting ancestor with nested scopes, merged introductory paragraphs, ATX/Setext headings, nested quotations, explicit unheaded HTML scopes, single-child articles, heading-only containers, equal-rank nested titles, semantic joins, packing, size limits and source citations. All three frozen runtimes were independently reconstructed from Git and the patches and matched their recorded fingerprints.

This comparison measures literal `passage.text`, not optional introduction metadata, direct node lookup or generated answers. It holds hit count and each passage's ceiling fixed, rather than forcing equal total delivered text. A different reader or a larger result count might recover missing evidence, but was not tested here. Results cover one embedding model and token budgets; character-budget and JSON retrieval effects are not established. Strict scopes remain the implemented structural policy, with the coverage tradeoff recorded explicitly.

With the existing corpus and embedding caches:

```sh
node benchmarks/headed-scopes-freeze.mjs
node benchmarks/headed-scopes.mjs --arm=before
node benchmarks/headed-scopes.mjs --arm=ownership
node benchmarks/headed-scopes.mjs --arm=scoped
python benchmarks/headed-scopes.py
```

Python requires NumPy. The runner allows zero new embedding tokens by default; use an explicit `--new-tokens=N` allowance when rebuilding missing vectors. [Runtime fingerprints](../headed-scopes-runtimes.json) · [Replay instructions and cache details](../README.md)
