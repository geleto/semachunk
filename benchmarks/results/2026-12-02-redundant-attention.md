# Sentence removal, attention and CPU cost

The core's **total forward attention to a context sentence** agreed with the manual review in 36 of 45 within-window comparisons. Measuring the core again with the sentence masked also agreed in 36. The current attention score agreed in 20. These 45 comparisons come from seven windows and share sentences. The retrieval score for these new methods remains unmeasured.

## Speed on the local CPU

The pinned six-layer MiniLM ran on an Intel Core i5-1135G7 with four inference threads, FP32 ONNX Runtime 1.32.0, and a batch size of one. The table shows the two runs' warm medians, seven timed forwards per length per run. Each forward encoded the entire input and returned its final token states. Times exclude loading the model, tokenization and retrieval indexing.

| Input WordPieces | Time per encoding | Input WordPieces per second |
|---:|---:|---:|
| 128 | 64–65 ms | 1,980–1,990 |
| 256 | 85–129 ms | 1,980–3,020 |
| 512 | 140–176 ms | 2,900–3,650 |

For the 498-token meeting window, the original plus eight independently rendered deletions took **1.29–1.68 seconds**. Computing final-layer A and V once and updating all eight candidates took **0.19–0.23 seconds** including that forward. Once the activations were available, the eight updates took **22–28 ms in total**. Each pipeline timing used five warm repeats per run. The timing file contains the latest run, including the observed range of individual forwards.

The four validation folds have 1,021 eligible windows with a median of six removable units and a 90th percentile of twenty. Checking every unit once would add **9,218 forwards**. Retesting every survivor after each accepted deletion adds further passes. The cheap update needs token-level A and V during the initial forward. Pooled sentence scores alone omit the values needed for this update.

## What the model attends to

The review covered all 142 context units in 28 windows selected across seven domains. Fourteen units were marked as plausible removals. Every one had a core sentence where **both** directed scores reached 0.5. Requiring both directions would keep all 14 and discard 27 of the 128 units the reviewer kept. The six-layer average and each frozen direction, geometry, renormalization and projected-V nominee also kept all 14. The sign-off in the acoustics discussion cleared 0.5 in both directions in every one of the 36 head/layer combinations in the last three layers. The review includes only windows where the current rule originally kept everything. [Review and sampling method](2026-12-02-kept-context-review.md)

In the separately selected Welsh education discussion, the greeting scored above **both** explanations in 32 of those 36 head/layer combinations, taking the strongest direction and core sentence per combination. The total share of the core's attention received by each sentence gives a different ordering.

| Context unit | Current density | Total forward attention to scored pieces | Core change with positions fixed | Core change after actual deletion |
|---|---:|---:|---:|---:|
| “Good morning.” | 2.115 | 0.33% | 0.00202 | 0.00920 |
| GCSE resits take priority | 0.760 | 2.22% | 0.00113 | 0.00188 |
| Explanation of the fall in baccalaureate participation | 0.664 | 2.79% | 0.00287 | 0.00375 |

Density averages over pairs of scored WordPieces and multiplies by the input length. Under uniform attention a two-token sentence and a twenty-token sentence both have density 1. A few high-attention words can lift a short sentence's average. To get total forward attention, sum the attention going to the sentence's scored pieces, average over the querying pieces in a core sentence, and take the maximum across core sentences. Both calculations use the last three layers and all twelve heads. The winner for the forward direction can differ from the winner for the current bidirectional maximum.

## Attention per word, sentence and layer

Each comparison pairs one candidate for removal with one unit the review kept **in the same window**. A lower score for the removal candidate earns a win and a tie earns half a win. One of the eight windows with a deletion candidate had only one context unit, leaving seven windows with both labels.

| Measure | Agreement on the 45 comparisons |
|---|---:|
| Current maximum of the two directed densities | 20/45 |
| Core → context density per scored WordPiece | 22/45 |
| Forward attention mass per destination word | 21/45 |
| Mean density giving each word equal weight on both sides | 22/45 |
| Sentence length alone | 32.5/45 |
| Total forward attention to the sentence | **36/45** |
| Six-layer attention path share | 35/45 |
| Change from updating final-layer A and V | 31/45 |
| Core change from a full forward pass with the sentence masked | **36/45** |
| Core change from a full forward pass after removing the text | 26/45 |

Word scores group the original WordPieces by Unicode word boundaries, keeping each model token intact. A scored symbol outside a word receives its own group. The first per-word measure divides forward mass by the number of receiving words. The second gives each word equal weight and each of its pieces an equal share of that weight. Every comparison uses the original model input.

Length explains part of the sentence-level result. The marked units had median length 11.5 WordPieces, versus 19.5 for the units kept. Only seven comparisons had lengths within 25% of each other. In the separate greeting window, total forward attention agreed with the review on 114/117 comparisons and length alone on 113/117. A length-only control is needed in a retrieval experiment.

An exact match of a complete sentence of at least six scored pieces against the protected core picked up the duplicate company address, saving 16 WordPieces. Adding a short list of standalone, speakerless courtesy phrases for transcripts picked up three units totaling 10 WordPieces in the separate greeting window. Together these rules selected one of the 14 flagged sample units and none of the 128 units the review kept. The examples informed those rules.

## Updating connections and measuring propagation

For every context unit we ran the encoder on the actual rendered deletion and again with the unit masked at every layer in its original positions. Every token in the protected core was aligned to its original occurrence. Core change is the mean of **1 minus cosine similarity** between corresponding core-token states. We measured it at the input and after each of the six layers.

Masking removes the unit's influence on the remaining tokens while preserving their position embeddings. Median core change for the 14 marked units rose from zero at input to 0.000036 after layer one and 0.00146 after layer six. Physically removing an earlier sentence also shifts the core. For “Good morning.” that shift already produced a core change of 0.10683 before the first attention layer. After six layers, deleting the greeting moved the core more than deleting either GCSE explanation. Even with positions fixed, the nearer greeting moved the core more than the first explanation. A sentence's influence on the core and its value as a possible answer can differ.

We also removed two sentences together in three windows. In the insurance example, masking the repeated age limit changed the core by 0.000403 on its own and by 0.000524 after the other statement of that limit was masked. This second number compares directly with the state after the first mask. Individual effects depend on what the window still contains.

The inexpensive connection update uses the cached final-layer attention weights and values. It removes the sentence's keys, renormalizes each core query's remaining weights, and recomputes the projected value sum. This gives the exact change to that attention output for fixed layer inputs. Earlier-layer changes require updated queries, keys and values downstream. The six-layer path estimate follows existing attention weights backwards from the core, assigning half the weight to the residual path at each step and counting a visit to the candidate once. That residual weight is a heuristic.

Across the 540 within-window pairs of units in the sample, the final-layer update agreed with the full masked encoder about which unit moved the core less on **456/540 (84.4%)**. Six-layer path share agreed on 440/540 (81.5%). These comparisons concern encoder sensitivity. The 45 comparisons above concern the manual removal judgment.

For retrieval, the first metric to benchmark is a global threshold on **total forward sentence attention**, with length alone as a control and full masked re-encoding as an offline reference. Measure freed WordPieces and cited-answer coverage before and after refill. A short name, number or qualification can have little effect on the core and still answer a query. These examples support comparing the metrics on retrieval before using any of them for automatic removal.

## Reproduction

The diagnostic uses the frozen MiniLM weights, input hashes, review labels and selector decisions. Variants expose additional ONNX outputs from the existing graph. Direct softmax of the projected Q/K products reproduced the observed attention on checked rows within 0.000001. The per-head means reproduced the cached densities to FP32 tolerance and the frozen keep decisions matched. The numeric file includes measurements for all 164 single-unit ablations, the three paired deletions, matched-length comparisons, candidate ordering and CPU timings. [Measurements](2026-12-02-redundant-attention.json) · [Original retrieval results](2026-12-02-attention-refine.md)

```powershell
& '.\benchmarks\.cache\attention-refine\python\Scripts\python.exe' -X utf8 benchmarks/inspect-redundant-attention.py
```
