# Selecting a 512-token chunk context window with 8-bit ModernBERT-base

The experiment ran on 2026-12-02 and 2026-12-03. The encoder read each scorable wider window once per source. An absolute sentence threshold could retain all, some or none of the context. Eligible sentences then competed for space alongside the protected semantic core. Each semantic retrieval key embedded exactly the text returned for that hit.

Development selected the **trained sentence scorer** at a cutoff of **0.50**. It missed the predeclared retrieval criterion.

Success required either a budgeted top-five gain of at least one percentage point over ordinary 512 in one ranking mode, with a positive paired lower bound and the other budgeted and both first-hit lower bounds above −0.5 points, or first-hit and top-five lower bounds above −0.5 points against ordinary 1,024 in both modes while returning at least 20% fewer top-five tokens.

## Four historical validation folds

The results cover 2,126 questions. The scores weight domains equally. Complete @1 and @5 require every cited non-whitespace character of at least one accepted evidence set. The 2,048-token comparison takes consecutive whole hits from the top five, stopping before the first hit that exceeds the remaining budget.

| Window | Dense @1 | Dense @5 | Dense @5 within 2,048 | Reranked @1 | Reranked @5 | Reranked @5 within 2,048 | Reranked top-five tokens |
|---|---|---|---|---|---|---|---|
| Unpruned 512 | 59.32% | 87.84% | 84.63% | 62.11% | 91.09% | 87.29% | 1,951 |
| Unpruned 768 | 56.51% | 90.04% | 77.95% | 63.45% | 91.50% | 83.09% | 2,547 |
| Unpruned 1,024 | 60.91% | 89.90% | 77.76% | 67.21% | 91.49% | 81.23% | 3,069 |
| Two-way attention | 56.79% | 86.25% | 83.67% | 60.90% | 89.18% | 86.54% | 1,757 |
| Trained sentence score | 56.12% | 84.97% | 81.26% | 60.30% | 88.40% | 84.59% | 1,853 |

Keep ordinary 512 under the shared retrieval budget. The selected method returned 5.0% fewer reranked top-five tokens than ordinary 512, and its budgeted evidence coverage fell by 2.70 points. For a caller reading one result, ordinary 1,024 raised reranked first-hit coverage by 5.10 points. Its unrestricted top-five gain was 0.40 points.

Across development and all four validation folds, the ordinary 512 control reproduced the earlier hits, text and source spans in rank order under dense and reranked search, both with and without the structural candidates. Every score agreed to within 1e-10.

Paired changes for the development-selected method are in percentage points. Brackets give 95% intervals from 2,000 source-cluster bootstrap draws within domains. Gain and loss counts are unweighted numbers of questions.

| Compared with | Ranking | First hit | Top five | Top five within 2,048 | Budgeted gains / losses |
|---|---|---|---|---|---|
| Unpruned 512 | dense | -3.20 [-7.04, +0.17] | -2.87 [-5.93, +0.04] | -3.37 [-6.50, -0.37] | 61 / 71 |
| Unpruned 512 | default | -1.81 [-5.98, +1.92] | -2.69 [-4.24, -1.07] | -2.70 [-5.98, -0.11] | 56 / 64 |
| Unpruned 1,024 | dense | -4.79 [-9.00, -1.07] | -4.93 [-10.90, +0.71] | +3.50 [-1.87, +8.37] | 203 / 73 |
| Unpruned 1,024 | default | -6.91 [-11.14, -3.09] | -3.09 [-6.83, +0.80] | +3.36 [-1.22, +7.28] | 176 / 61 |

### With the structural companion

These runs add the same structural candidates to each index. Their search, lexical reranking and source citations follow the existing benchmark.

| Window | Dense @1 | Dense @5 | Dense @5 within 2,048 | Reranked @1 | Reranked @5 | Reranked @5 within 2,048 | Reranked top-five tokens |
|---|---|---|---|---|---|---|---|
| Unpruned 512 | 68.60% | 90.74% | 89.00% | 70.92% | 90.75% | 89.59% | 1,922 |
| Unpruned 768 | 69.12% | 91.36% | 89.14% | 71.40% | 91.31% | 89.46% | 2,094 |
| Unpruned 1,024 | 69.12% | 90.37% | 88.50% | 71.97% | 90.59% | 89.07% | 2,214 |
| Two-way attention | 67.70% | 90.14% | 88.51% | 69.51% | 89.79% | 88.76% | 1,861 |
| Trained sentence score | 67.33% | 89.02% | 87.58% | 70.28% | 89.82% | 88.96% | 1,891 |

## Sentence decisions

The four folds contain 4,232 semantic anchors. The selector could score removable context at 2,676. At 267 of these the wider text already fit within 512 tokens. The reader preserved 250 indivisible cores that themselves exceeded 512 tokens.

The ordinary 512 window served as a fallback at 5 anchors with an unscorable unit and 2 where parser units left text uncovered. Another 1,277 anchors had no removable context, and 272 cores filled or exceeded the output budget.

| Selector | Kept all | Kept some | Kept none | Removable tokens freed | Units below threshold | Units rejected for space | Anchors retaining text beyond ordinary 512 |
|---|---|---|---|---|---|---|---|
| Two-way attention | 46 | 974 | 1656 | 95.88% | 96.42% | 1.70% | 328 (12.26%) |
| Trained sentence score | 15 | 1986 | 675 | 78.04% | 64.35% | 23.67% | 1,682 (62.86%) |

Removable tokens are the exact candidate-window token count minus the protected core token count. Removal is measured after rendering the selected text. Unit rejection rates use all scorable context units as their denominator. All contexts in this table used the same family-specific threshold.

Deduplication by source spans produced 4,125 ordinary 512-token windows, 3,931 ordinary 1,024-token windows and 4,228 windows for the chosen selector. These averaged 415, 690 and 386 tokens, respectively.

### Decisions at previously examined anchors

Two separate resolutions at anchor 26 end with the same vote. The source offsets in the data file distinguish the occurrences. These examples describe individual indexing decisions.

| Source and anchor | Candidate | Outside ordinary 512 | Attention | Trained score |
|---|---|---|---|---|
| qmsum-test-13 #73 | Good morning. | no | below threshold (0.035) | below threshold (0.215) |
| qmsum-test-13 #73 | We've given priority to GCSE resits rather than doing the Welsh bac at present. | no | below threshold (0.021) | below threshold (0.486) |
| qmsum-test-13 #73 | So, at levels 1 and 2, there are fewer and fewer doing 1 and 2 in the baccalaureate because they're… | no | below threshold (0.028) | kept (0.653) |
| psf-2012 #26 | Approved, 6-0-0. | no | below threshold (0.035) | below threshold (0.152) |
| psf-2012 #26 | Approved, 6-0-0. | yes | below threshold (0.021) | below threshold (0.131) |
| story-of-prince-yamato-take #38 | Realizing his danger he tried to retreat, but no sooner did he turn his horse in the opposite direction… | yes | below threshold (0.047) | capacity (0.622) |

The Yamato question asks what he saw when he tried to retreat. The sentence saying that the prairie was on fire lay outside ordinary 512, and the core plus that sentence needed only 465 tokens. The trained scorer admitted it at 0.622. A description of the princess's travels scored 0.716 and took enough space to exclude it. This was a packing decision after the threshold had passed the evidence.

Other anchors can still supply a sentence omitted at the inspected anchor. The actual reranked search outcomes for the two annotated questions were as follows.

| Question | Unpruned 512 | Unpruned 1,024 | Two-way attention | Trained score |
|---|---|---|---|---|
| psf-2012/2 | first hit | first hit | first hit | first hit |
| story-of-prince-yamato-take/75 | first hit | first hit | first hit | first hit |

## Independent papers

These 49 questions cover 16 papers outside the historical and semantic-settings corpora. Paper IDs were selected by a frozen hash order. All mappable questions were retained. Source IDs and canonical document bodies were disjoint across the six folds. Both selectors used their historical development thresholds. The evidence spans cover whole annotated paragraphs, so dropping part of a cited paragraph can change complete coverage. [QASPER dataset](https://huggingface.co/datasets/allenai/qasper)

| Window | Dense @1 | Dense @5 | Dense @5 within 2,048 | Reranked @1 | Reranked @5 | Reranked @5 within 2,048 | Reranked top-five tokens |
|---|---|---|---|---|---|---|---|
| Unpruned 512 | 38.78% | 83.67% | 79.59% | 38.78% | 85.71% | 81.63% | 1,890 |
| Unpruned 768 | 40.82% | 87.76% | 79.59% | 40.82% | 89.80% | 81.63% | 2,097 |
| Unpruned 1,024 | 36.73% | 87.76% | 79.59% | 36.73% | 89.80% | 83.67% | 2,211 |
| Two-way attention | 34.69% | 81.63% | 81.63% | 32.65% | 83.67% | 83.67% | 1,736 |
| Trained sentence score | 34.69% | 79.59% | 77.55% | 34.69% | 85.71% | 83.67% | 1,772 |

On those papers, the trained scorer gained 1 and lost 0 budgeted reranked outcomes against ordinary 512. It gained 1 and lost 3 first-hit outcomes. The small paper set is reported separately from the historical result.

## Development and computational cost

The development index contained 66 sources and 758 scored questions. Four source-held-out fits supplied predictions for choosing the trained cutoff. The final head used all 12,996 development candidate examples, including 1,557 overlapping a cited span. Other units received weak negative labels. The head uses contextual sentence states, both attention directions, core cosine, length, distance and side. Raw attention uses the geometric mean of the two directional masses, averaged over heads and the eight global layers.

| Development cutoff | Dense @1 | Reranked @1 | Dense budgeted @5 | Reranked budgeted @5 | Reranked top-five tokens |
|---|---|---|---|---|---|
| raw-0.01 | 48.11% | 52.46% | 69.05% | 74.57% | 1,811 |
| raw-0.03 | 46.45% | 53.46% | 66.51% | 74.57% | 1,718 |
| raw-0.08 | 48.37% | 52.82% | 70.41% | 74.01% | 1,531 |
| learned-0.25 | 47.11% | 51.61% | 65.56% | 70.30% | 1,789 |
| learned-0.5 | 43.92% | 50.21% | 70.20% | 75.28% | 1,669 |
| learned-0.75 | 48.18% | 50.38% | 67.41% | 73.24% | 1,482 |

The INT8 encoder processed 2,852 distinct per-source windows and 2,766,027 native token positions. Forward calls took 139.5 minutes in total, averaging 330 native tokens/second and 2.93 seconds/window. This timing covers the ONNX calls. The historical inference worker on the four-core Intel i5-1135G7 reached 1.58 GiB peak resident memory.

The input and output budgets use the chunker's cl100k tokens. The actual model inputs ranged from 32 to 1,291 ModernBERT positions, including special tokens. Their median was 1,051. The pinned 151,074,463-byte INT8 graph uses the base model's native 8,192-position context. [Model authors' description](https://huggingface.co/blog/modernbert)

The retrieval embedding service reported 6,651,281 newly embedded tokens across 93 requests, including the ordinary controls and the additional paper indexes. Previously computed vectors were reused by exact input text. ModernBERT ran locally during indexing.

## Reproduction

Run from the repository root with the historical corpus and embedding caches built by the earlier studies. This run used NumPy 2.5.5, ONNX 1.23.2, ONNX Runtime 1.32.0 and tokenizers 0.22.2. Uncached retrieval keys use the same text-embedding-3-small provider and 1,536 dimensions as the controls.

```powershell
$python = 'benchmarks/.cache/attention-refine/python/Scripts/python.exe'
$bench = 'benchmarks/modernbert-context'
$folds = @('development','confirmation','fresh','holdout','replication')
foreach ($fold in $folds) { node "$bench/geometry.mjs" $fold }
node "$bench/external.mjs"
& $python "$bench/model.py" setup
& $python "$bench/model.py" score @folds external
& $python "$bench/fit.py" train confirmation fresh holdout replication external
node "$bench/retrieve.mjs" development
& $python "$bench/grade.py" select
foreach ($fold in @('confirmation','fresh','holdout','replication','external')) { node "$bench/retrieve.mjs" $fold }
node "$bench/cases.mjs"
& $python "$bench/grade.py" report
& $python "$bench/report.py"
node --test "$bench/pack.test.mjs"
```

The frozen protocol gives the success margins, fallback rules and selection order. The data file includes per-domain scores, first-hit evidence F1, token use, reference comparisons and paired intervals for both indexes. [Protocol](../modernbert-context/protocol.json) · [Measurements](2026-12-03-modernbert-base-int8.json)
