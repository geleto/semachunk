# Do adjacent block pairs or a better passage ranking improve retrieval?

**Ranking produced the larger gain.** Adding a 15% lexical score across the full index and reranking the first ten passages with 25% MiniLM lifted semantic first-hit accuracy from **63.13% to 68.62%** on the established suite and **41.63% to 46.78%** on the new sources. Five-passage coverage moved from **87.07% to 87.97%** and **75.28% to 80.76%**, respectively. Structural search also benefited. The original adjacent-pair candidate policy added 1,007 passages on the established suite and failed to outperform structural search on the new sources. [Per-question measurements, source manifests, intervals and costs](2026-11-28-passage-reranking.json.gz)

| Retrieval and ranking | 201 sources, complete first / across five | 48 new sources, complete first / across five |
| --- | ---: | ---: |
| Published blocks | 62.73 / 86.12% | 42.14 / 71.17% |
| Published semantic | 63.13 / 87.07% | 41.63 / 75.28% |
| Blocks, 15% full-pool BM25 | 66.21 / 87.15% | 43.29 / 74.49% |
| Semantic, 15% full-pool BM25 | 65.97 / 87.51% | 46.52 / 78.65% |
| Blocks, 15% full-pool BM25 then 25% MiniLM | 67.72 / 87.49% | 44.42 / 77.15% |
| **Semantic, 15% full-pool BM25 then 25% MiniLM** | **68.62 / 87.97%** | **46.78 / 80.76%** |

With that last ranking policy applied equally, semantic led blocks on first hits in all seven validation search scopes. It led across five in five scopes. The two exceptions used the same 69 replication documents. The historical aggregate differences were **+0.90 points first / +0.48 across five**, with paired 95% intervals of **−0.47 to +2.86 / −0.46 to +1.58**. On new sources the differences were **+2.36 / +3.61**, with intervals of **−0.73 to +7.76 / −0.23 to +7.37**. Several scopes reuse the same questions in a wider search pool. These results favor retaining semantic as a quality option. Blocks still offers the smaller index and closely comparable historical performance.

| Search scope | Blocks with both ranking steps, first / across five | Semantic with both ranking steps, first / across five |
| --- | ---: | ---: |
| Confirmation, 74 documents | 74.81 / 91.85% | 75.00 / 92.45% |
| Replication, original pools | 79.46 / 96.18% | 80.89 / 95.08% |
| Replication, across all 69 documents | 74.96 / 92.07% | 76.87 / 90.58% |
| Later holdout, original pools | 56.73 / 83.13% | 57.18 / 85.50% |
| Later holdout, across all 58 documents | 45.57 / 69.87% | 46.75 / 71.78% |
| New sources, known document | 49.05 / 82.80% | 50.74 / 86.46% |
| New sources, across all 48 documents | 39.79 / 71.50% | 42.82 / 75.05% |

The gains came with comparable reading lengths. For semantic the mean first passage was 431 tokens before and after on the established suite. On new sources it fell from 454 to 447 tokens. First-passage evidence F1 moved from 21.69% to 22.73% historically and from 20.72% to 20.30% on new sources. The metric tracks evidence density as well as completeness.

## Adjacent pairs

Structural search already scores each 256-token hierarchical chunk and its best paragraph equally, then returns up to 512 tokens of citation-preserving context. Public `semantic` keeps that structural layout and adds similarity-based chunks, with section scoring and neighbour scoring on the semantic cores. Both readers can therefore present neighbouring sentences needed for a complete answer. [Published retrieval configuration](2026-11-28-blocks-retrieval.md)

Across the 201 established sources, 3,399 of the 5,614 extra semantic candidates had exactly the same core text and cited positions as a structural chunk. Of those, **2,653 also returned an identical reading passage** and 746 returned a different window around that core. Two candidates with a different core also returned an existing structural reading window. Counting unique displayed texts and citation spans, including repetitions within each layout, the 5,425 structural candidates offered 4,845 distinct passages and the 11,039 combined candidates offered 7,460. This distinction matters because an identical core vector can still serve as a different passage to the reader.

We checked every allowed passage against the accepted references, independently of its retrieval score. Full semantic made a complete single-passage answer newly available for **one of 1,759 established questions and one of 367 new questions**. Both were meeting questions. Original adjacent pairs made one additional established question answerable and zero new questions. On the new set, the two-point rise in the semantic single-passage ceiling came entirely from one of the 16 meeting questions. Alternative partitions can still improve retrieval by ranking a useful version of evidence already present in blocks higher, or by returning complementary spans across five results.

| Single-passage answer available anywhere in the index | 201 established sources | 48 new sources |
| --- | ---: | ---: |
| Blocks | 93.17% | 87.41% |
| Blocks + original adjacent pairs | 93.51% | 87.41% |
| Published semantic, both layouts | 93.38% | 89.49% |

The inexpensive alternative to a second semantic layout joins two whole adjacent structural chunks. A pair must lie within the permitted section or record, fit the existing 512-token reading limit, and produce a new citation window. Its retrieval score can be computed from the existing chunk and paragraph embeddings. Each pair adds one candidate and its two references. It requires no new embedding.

| First-stage candidates | Candidates on 201 sources | Complete first / across five, 201 sources | Complete first / across five, 48 new sources |
| --- | ---: | ---: | ---: |
| Structural blocks | 5,425 | 62.73 / 86.12% | 42.14 / 71.17% |
| Blocks + original adjacent pairs | 6,432 | 63.11 / 86.61% | 41.72 / 70.76% |
| Blocks + development-selected adjacent pairs | 7,067 | 63.01 / 85.92% | 39.27 / 69.77% |
| Same budget as the selected pairs, most similar edges | 7,067 | 61.83 / 84.20% | 40.07 / 70.72% |
| Same budget, evenly spaced eligible edges | 7,067 | 61.98 / 84.56% | 38.89 / 66.48% |
| Published semantic, both layouts | 11,039 | 63.13 / 87.07% | 41.63 / 75.28% |

The original policy budgets about 20% of the structural chunk count for joins, rounded per document with at least one if eligible. It selects the least similar facing paragraphs. For each join it puts 75% of the score on the query's cosine to the normalized sum of the two chunk vectors and 25% on the higher of the two paragraph scores. The development sweep tested 150 combinations of where to join, how many pairs to offer, how to weight the facing paragraphs, and whether to penalize a join in ranking. Development chose 35% and selected edges whose similarity dropped furthest relative to adjacent eligible edges. The two same-budget controls change only the selection of edges. [Pair selection and scoring](../passage-reranking.py)

On the new documents the original policy added 272 candidates to the 1,433 structural chunks. It changed the first passage on 18 of 367 known-source searches and 23 of 367 all-document searches. In each search scope it gained two complete first hits and lost three. The 35% policy added 458 candidates. It changed 47 and 49 first passages in the two searches, gaining 6 and 5 complete hits while losing 9 and 6. The additional windows rarely changed which evidence the reader received, and when they did the change went both ways.

Giving the pairs the same three-way second-stage score as the structural control produced 67.30 / 87.46% for the 20% pairs and 67.27 / 87.06% for blocks on the established suite. The new-source scores were 43.48 / 75.53% for pairs and 43.95 / 75.89% for blocks. Expanding the budget to 35% produced 67.87 / 86.18% and 40.35 / 75.58%. There is little support for another public chunking strategy based on adjacent pairs.

## What changed in ranking

On the established suite both layouts put a passage containing the entire answer somewhere in the first ten on **87.07%** of questions. Their actual first-hit rates were 62.73% and 63.13%. On the new sources the corresponding ten-candidate ceilings were 73.08% for blocks and 74.97% for semantic, against first-hit rates of 42.14% and 41.63%. This is an upper bound for an ideal single-passage selector. The five-passage union can exceed that bound when different passages supply different evidence.

The first stage uses the published retrieval scores and removes windows with at least 75% same-source overlap. The second stage sees the question and each actual displayed passage, including its reading context. Its input is the first five or ten distinct results. The BM25-only experiment also tested 20 and 40. All returned passages keep their original text, citation spans and 512-token maximum. The second stage can only promote evidence that survived the first stage.

Development selected a score of **50% original retrieval, 25% BM25 and 25% MiniLM**. Each score is standardized across that query's shortlist before fusion. MiniLM reads the question and passage together. The lexical control fuses the original rank with BM25 rank, giving them equal weight and using a reciprocal-rank constant of five. It computes term frequencies on the displayed text and estimates document frequencies from the structural passages in the search pool. The selected three-way score used a background vocabulary frozen on development. The results also include a transfer that estimates document frequencies from the search pool. [Ranking and selection](../passage-reranking-report.py)

Giving BM25 access to the full candidate pool also lets it introduce passages the original ranking missed. A separate development sweep selected **85% original score and 15% BM25**, standardized across all candidate passages before overlap suppression. The score uses the caller's structural windows for document frequencies. It raised historical first-hit accuracy by 3.48 points for blocks (95% interval +1.07 to +6.02) and 2.84 for semantic (+0.75 to +5.31). On the 48 new sources the gains were 1.15 points for blocks (−1.33 to +3.66) and 4.89 for semantic (+1.18 to +10.56). This first-stage comparison used identical candidate passages, citations and existing vectors throughout. [Full-pool hybrid scoring](../passage-hybrid-ranking.py)

The new semantic lead over equally optimized blocks was concentrated in the 16 meeting questions. Under the 85/15 score the differences were **+9.38 points first / +12.50 across five in meetings**, +0.33 / 0.00 in fiction and 0.00 / 0.00 in papers. Giving MiniLM 25% of the final score left +6.25 / +12.50 in meetings, +0.82 / +0.49 in fiction and 0.00 / −2.17 in papers. These are within-domain differences averaged over the known-source and all-document searches. The equal-domain aggregate gives each meeting question much more weight than each story question.

For the two-stage combination we first selected ten distinct windows with the 85/15 score. We then standardized that score and the MiniLM output within those ten and combined them 75/25. This kept the neural share previously selected on development. A second comparison used the original three-way formula on the new shortlist, giving the hybrid score 50%, BM25 25% and MiniLM 25%. We also applied the same 25% neural share to the original dense shortlist to isolate the effect of moving BM25 forward.

| Semantic ranking ablation | 201 sources, first / across five | 48 new sources, first / across five |
| --- | ---: | ---: |
| BM25 fused with original rank on the first ten | 63.33 / 86.59% | 43.66 / 79.85% |
| 25% MiniLM on the original ten | 66.67 / 87.40% | 42.47 / 77.81% |
| Original ten with 50% original, 25% BM25 and 25% MiniLM | 68.60 / 86.93% | 44.62 / 80.79% |
| 15% full-pool BM25 then 25% MiniLM | 68.62 / 87.97% | 46.78 / 80.76% |
| 15% full-pool BM25 then the three-way score | 68.62 / 87.53% | 45.16 / 81.07% |

Including BM25 at both stages gave up 1.62 points first on the new sources for 0.31 points across five. The simpler second stage uses the already-computed first-stage score and one model score. In the original three-way experiment, choosing the lexical background from the caller's pool in place of the fixed development background produced 67.99 / 87.23% historically and 44.33 / 79.39% on new sources. A separate development-selected gate ran the neural model when the cheap lexical and retrieval scores left the two best candidates close. It used MiniLM on 74% to 84% of semantic searches by raw query count, preserved the original three-way first-hit rates to within 0.02 points, and lost 0.21 points across five historically. Its new-source rates matched the ungated three-way score. That gate was evaluated on the original shortlist.

For BM25 applied after the original retrieval, development selected a shortlist of ten even when offered 20 and 40. Extending ten to 40 moved structural search from 63.36 / 87.08% first / across five to 62.72 / 87.11% on the historical suite. On the new sources it moved 45.17 / 72.65% to 42.44 / 75.91%. For semantic the same change moved 63.33 / 86.59% to 63.06 / 87.81% historically, and 43.66 / 79.85% to 43.42 / 79.40% on the new sources. A larger shortlist provided more evidence for some five-result answers while giving distractors more chances to become the first result.

The experiment tested two local MS MARCO cross-encoders and a separate dense control using the cosine to a fresh embedding of the complete displayed text. The smaller model uses two transformer layers and MiniLM uses six. Both used pinned INT8 ONNX weights. Question and passage share a 384-WordPiece input. Longer passages are read in overlapping balanced windows with 64 WordPieces of overlap, taking the highest relevance score. We also evaluated a 512-WordPiece window for the smaller model. Every input token was scored. The original shortlists contained 51,101 distinct question-and-text pairs. Moving BM25 to the first stage brought 4,105 additional pairs into the two public strategies' top tens across development and validation. The three-way reranker needs one query embedding for the first stage and no additional stored passage vectors. The full-window dense control embedded all eligible windows and used 6,806,691 additional input tokens across the five document sets. [MiniLM model](https://huggingface.co/cross-encoder/ms-marco-MiniLM-L6-v2), [TinyBERT model](https://huggingface.co/cross-encoder/ms-marco-TinyBERT-L2-v2), [local scoring](../passage-cross-encoder.py)

Replacing the order of the original five semantic hits with cosine to the complete displayed text dropped first-hit accuracy from 63.13% to **52.85%** on the established suite, and from 41.63% to **32.62%** on new sources. Development's 25% reciprocal-rank mixture with that cosine reproduced the baseline by construction. With five candidates and a rank constant of five, the maximum contribution of the auxiliary rank is too small to overcome the original lead of rank one over rank two. The five-passage union is fixed. TinyBERT used as the sole judge of the same five also lost first hits. Blending 25% TinyBERT into the original scores over ten did better at 64.54 / 86.70% historically and 41.96 / 77.81% on the new sources. Its 512-WordPiece variant reached 64.07 / 86.91% and 42.27 / 78.48%. The evidence supports retaining the first-stage chunk and paragraph signals when scoring full reading passages.

### Two examples from new documents

On QASPER paper `1712.00733`, the original first structural result said the experiments compared against baselines. The second result actually listed all four baselines. The three-way reranker moved it to first. On paper `1911.04873`, the direction reversed. The experiments section described the LSTM translation architecture and attention mechanism the question asked for. Reranking moved a general introduction to machine translation ahead of it. Both comparisons searched within the correct paper, so source selection and chunk boundaries were identical.

## Query cost and deployment choice

| Added operation | Warm median per query | 95th percentile |
| --- | ---: | ---: |
| Full-pool BM25 and score fusion, 1,864 structural candidates | 0.38 ms | 0.61 ms |
| Full-pool BM25 and score fusion, 3,763 combined semantic candidates | 0.65 ms | 1.14 ms |
| BM25 and rank fusion on ten hits, precomputed term counts | 0.10 ms | 0.21 ms |
| BM25 and rank fusion on ten hits, tokenize the passages on query | 2.11 ms | 3.22 ms |
| TinyBERT, read ten passages | 104 ms | 119 ms |
| MiniLM, read five passages | 485 ms | 666 ms |
| MiniLM, read ten passages | 903 ms | 1,068 ms |

These are incremental warm times on a four-core Intel i5-1135G7 over 36 questions from the shared 58-document holdout. Neural timings include query and passage tokenization and all model windows, with four inference threads and no batching across queries. The lexical timings use prepared corpus statistics. Full-pool BM25 used 3.60 MB of numeric postings for blocks and 5.81 MB for semantic, sharing identical displayed strings. Those figures count the 32-bit passage IDs and 64-bit weights, and exclude dictionaries, term strings and runtime overhead. The pinned TinyBERT and MiniLM model files were 4.52 MB and 23.20 MB. The timing excludes the existing query embedding, dense search and common citation-overlap filtering. Full-pool standardization requires the score distribution over the searched collection. An approximate vector database that supplies only a shortlist would need a different integration.

The first change I would carry into shared search is the 15% full-pool BM25 score. It helps both strategies with one query embedding and a small lexical index. I would make the 25% MiniLM step an optional quality setting on either strategy. It has a measurable first-hit benefit for semantic on the established suite and adds nearly a second on this CPU. The source-paired intervals and the concentration of new-source gains in meetings favor keeping the lower-cost structural index available.

## Evaluation and reproduction

Development used 758 questions about 66 sources. The established validation suite has 1,759 distinct questions about 201 sources in seven domains. Its five search scopes produce 2,711 question and pool combinations. A second evaluation set was frozen before model scoring. It contains 20 additional FairytaleQA stories with 305 questions, ten QMSum meetings with 16 questions, and 18 QASPER papers with 46 questions. Source IDs, normalized document content and normalized questions were checked against all prior sources. We removed repeated questions that could refer equally to different new documents and fiction questions with only section-wide labels. Each of the 367 new questions was searched within its source and across all 48 documents. The new set covers three domains and gives each equal weight, so the meeting estimates are particularly sensitive to a few questions. [Corpus selection](../passage-reranking-corpus.py)

**Complete first** means the first returned passage covers every annotated source span of any one accepted reference. **Complete across five** allows the five results together to supply those spans. **First-hit evidence F1** measures how much of the cited answer the passage includes and how much of the passage that answer occupies. It can distinguish a precise passage from a long one with the same complete answer. The historical aggregate weights each domain equally within a search scope and each of its three question sets equally overall. The new aggregate gives equal weight to the known-source and all-document searches. The paired 95% intervals use 3,000 source-level bootstrap samples within each domain and keep the two searches of a repeated question paired. Values for passage length are rounded to whole tokens.

The original first-stage results matched both published strategies on every historical validation question by source, ordered citations and token count. For all 1,468 new strategy-and-scope searches, every passage in the first five also matched the literal public `search()` output by text, source ID, citation positions and token count. Indexing the 48 sources and embedding their questions used 968,132 new embedding tokens. The historical first stage reused its existing vectors. [Public API replay](../passage-reranking-verify.mjs), [original benchmark and cache prerequisites](2026-11-28-blocks-retrieval.md)

After integrating BM25 into passage search, we replayed the 367 new questions through the public API with BM25 enabled and disabled, for both strategies and both search pools. The first five matched their respective frozen rankings in all 2,936 searches, including the displayed text, source IDs, cited spans and token counts. The chunking-only control passes `{ rerank: false }`.

Across all 48 new sources, with BM25 disabled, semantic's first five missed complete evidence on 65 of the 367 questions (raw counts). For 32 misses, one of ranks six through ten already contained a complete reference. For one further question, five of the first ten passages together covered a reference. Of the 32 misses left after checking every five-passage subset of the first ten, 29 had a complete single passage elsewhere in the index. This gives a top-five study concrete cases for inspecting candidate ranking, overlap suppression and evidence split across passages.

Run from the repository root with the existing corpus and embedding snapshots. The local cross-encoder script downloads weights at pinned revisions and verifies the checksums. The experiment keeps inference scores in SQLite so the run can be resumed.

```powershell
$py = 'benchmarks/.cache/semantic-python/Scripts/python.exe'
$env:OPENBLAS_NUM_THREADS = '2'
& $py -m pip install --target benchmarks/.cache/passage-reranking/runtime onnxruntime==1.32.0 tokenizers==0.23.3
& $py benchmarks/passage-reranking-corpus.py
node benchmarks/passage-reranking-index.mjs
node benchmarks/passage-reranking-index.mjs replication
node benchmarks/passage-window-vectors.mjs development confirmation fresh holdout replication
& $py benchmarks/passage-reranking.py select
& $py benchmarks/passage-reranking.py shortlists
& $py benchmarks/passage-reranking.py replication shared-replication
& $py benchmarks/passage-reranking.py wide
& $py benchmarks/passage-reranking.py availability
$validation = 'replication','shared-replication','confirmation','fresh','shared-fresh','holdout','shared-holdout'
foreach ($m in 'tiny','tiny512','mini') { & $py benchmarks/passage-cross-encoder.py $m development }
& $py benchmarks/passage-reranking-report.py select
& $py benchmarks/passage-reranking-report.py select-gate
& $py benchmarks/passage-reranking-report.py wide-lexical
& $py benchmarks/passage-hybrid-ranking.py
& $py benchmarks/passage-hybrid-ranking.py shortlists
node benchmarks/passage-reranking-verify.mjs blocks bm25
node benchmarks/passage-reranking-verify.mjs semantic bm25
foreach ($m in 'tiny','tiny512','mini') { & $py benchmarks/passage-cross-encoder.py $m @validation }
& $py benchmarks/passage-cross-encoder.py mini development @validation --shortlists benchmarks/.cache/passage-reranking/hybrid-shortlists
& $py benchmarks/passage-hybrid-ranking.py second-stage
& $py benchmarks/passage-reranking-report.py report
& $py benchmarks/passage-reranking-report.py latency
foreach ($m in 'tiny','mini') { & $py benchmarks/passage-cross-encoder.py $m --latency }
& $py benchmarks/passage-hybrid-ranking.py latency
& $py benchmarks/passage-reranking-report.py costs
```
