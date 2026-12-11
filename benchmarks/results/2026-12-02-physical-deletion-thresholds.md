# Physical deletion at intermediate thresholds

**Only one tested physical-deletion threshold met all four validation bounds. It freed 1.67% of eligible context.** The six higher thresholds tested here freed 2.20% to 11.11%. All six missed the dense first-hit bound. Top-five evidence often survived a loss from the first hit. At 4.35% removal both top-five scores stayed within the half-point margin, while dense first-hit coverage fell 2.26 points. The cheaper final-layer update lost 1.60 points of reranked top-five coverage at 1.76% removal. [Full measurements and intervals](2026-12-02-physical-deletion-thresholds.json)

The earlier sweep left a gap between 1.67% and 32.45% physical removal on validation. At 32.45% it lowered reranked top-five evidence coverage by 1.06 percentage points. The next development threshold after the conservative setting was 0.002136970, which freed 12.22% and lowered reranked top-five coverage by 1.87 points. [Original measurements](2026-12-02-sentence-deletion.md)

This follow-up uses five new absolute score thresholds between 0.000647476 and 0.002136970 and also replays the upper endpoint on validation. Each sentence's score is the mean change, measured as one minus cosine similarity, in the protected core's aligned token representations when that sentence alone is physically deleted and the entire passage re-encoded. Delete all sentences below the threshold together and embed the resulting passage. Each semantic chunk keeps its own anchor until after pruning. A window can lose any number of removable sentences.

The study reuses the expensive per-sentence MiniLM calculations. Each distinct pruned passage uses its own retrieval embedding and is returned with its source citations. The same 758 development questions and 2,126 previously exercised validation questions are graded against the unpruned index. The four measures are complete evidence coverage in the first hit and in the union of the first five hits, with both dense ranking and default reranking. Changes are in percentage points and give equal weight to the domains. [Frozen thresholds and decision rule](../physical-deletion-thresholds.json)

## Physical deletion and retrieval quality

The four rightmost columns give validation changes from the unpruned semantic windows. Unpruned dense first-hit and top-five coverage were 59.32% and 87.84%. With default reranking they were 62.11% and 91.09%. The decision required more freed space, four development point changes of at least −0.50 points, and four paired validation 95% lower bounds above −0.50 points.

| Physical threshold | Context freed, development | Context freed, validation | Dense first Δ | Dense top five Δ | Reranked first Δ | Reranked top five Δ |
|---|---:|---:|---:|---:|---:|---:|
| 0.000647476 | 1.85% | 1.67% | −0.03 | −0.03 | +0.09 | +0.01 |
| 0.00075 | 2.64% | 2.20% | −1.60 | −0.17 | −1.64 | −0.13 |
| 0.0009 | 3.58% | 3.21% | −1.46 | −0.03 | −0.84 | −0.05 |
| 0.0011 | 5.10% | 4.35% | −2.26 | 0.00 | −0.83 | −0.03 |
| 0.00135 | 6.78% | 5.94% | −2.29 | −0.16 | −0.05 | −0.16 |
| 0.00165 | 9.05% | 7.71% | −1.46 | −0.29 | −0.03 | −0.33 |
| 0.002136970 | 12.22% | 11.11% | −1.25 | −0.34 | +0.24 | −0.36 |

The first increase, to 0.00075, lost 1.60 points on dense first-hit coverage (paired 95% interval [−5.07, +0.02]) and 1.64 points on reranked first-hit coverage ([−5.13, −0.02]). At 0.0009 and 0.0011 the top-five bounds individually held in both ranking modes. For 0.0011 the intervals were [−0.45, +0.44] points for dense top five and [−0.44, +0.28] for reranked top five. All thresholds through 0.00135 met the four development point criteria. At 0.00165 and 0.002136970, development reranked top-five coverage fell 1.79 and 1.87 points respectively. Every increase individually failed the full validation criterion. [Question counts, domain differences and paired intervals](2026-12-02-physical-deletion-thresholds.json)

Of the 210,999 removable WordPieces, 111,782 (53%) preceded the protected core. Physical deletion at 0.00135 freed 12,531 WordPieces, all after the core. At 0.002136970 it freed 23,447, of which only three preceded the core. Deleting earlier text shifts the positions of core tokens, which enter this MiniLM encoder with absolute position embeddings. The cached final-layer update holds those positions fixed. At its 1.76% setting it removed 1,836 WordPieces before the core and 1,877 after it. [Available context and matched removals](2026-12-02-sentence-deletion-all-anchors.json) · [Measured position effects](2026-12-02-redundant-attention.md)

At 0.0011, 721 of the 1,102 eligible anchors kept every context unit, 363 kept some, and 18 kept none. The 4.35% of removable context freed equals 0.50% of all validation anchor input tokens. All 4,232 protected cores stayed covered at every threshold. With structural companion passages included, the 0.0011 threshold changed dense first and top-five scores by 0.00 points and reranked first and top-five scores by −0.01 and −0.14 points. The window-only scores above govern the decision. The sweep used 716 fresh retrieval embedding inputs, 316,040 provider tokens and five requests. All per-sentence MiniLM scores came from the completed ablations. [Index geometry, capacity and costs](2026-12-02-physical-deletion-thresholds.json)

## How the cheaper final-layer score works

One intact MiniLM forward pass provides the final layer's attention weights and value vectors. For one core query token in one head, let `o` be its attention-weighted value sum. For a candidate sentence, let `m` be the sum of attention weights on its tokens and `c` their weighted value-vector contribution. Removing those keys and renormalizing gives `(o − c) / (1 − m)`. Repeat for the scored core tokens and heads, apply the model's output projection, and divide the Frobenius norm of the change by the norm of the original projection. Delete the sentence when this ratio falls below the threshold. [Scorer implementation](../inspect-redundant-attention.py)

The update is exact for that attention operation with the final layer's inputs fixed. The first five layers have already mixed the candidate's information into other tokens. The cheap calculation preserves those earlier influences. A sentence that receives substantial direct attention can still have a small score if the remaining values supply a similar signal.

Across 961 validation windows with two or more candidates, the final-layer update agreed with full position-preserving masking about which candidate affected the core less in 68,596 of 87,008 within-window pairs (78.84%). It agreed with full physical deletion in 59,565 of 87,005 non-tied pairs (68.46%). Three physical-deletion pairs tied. This measures agreement about encoder sensitivity. Retrieval is measured below.

| Final-layer threshold | Validation context freed | Dense first | Dense top five | Reranked first | Reranked top five |
|---|---:|---:|---:|---:|---:|
| Unpruned | 0.00% | 59.32% | 87.84% | 62.11% | 91.09% |
| 0.00700004 | 0.68% | 58.82% | 87.34% | 62.41% | 90.60% |
| 0.01190666 | 1.76% | 57.07% | 86.94% | 61.46% | 89.49% |
| 0.06889043 | 35.90% | 56.39% | 85.84% | 60.21% | 88.38% |

At 1.76% removal the final-layer update lost complete reranked top-five coverage on seven questions and gained it on one. The equal-domain change was −1.60 points with a paired 95% interval of [−3.09, −0.09]. At 0.68% removal it lost three and gained zero, with a change of −0.50 points and interval [−0.95, 0.00]. Every tested final-layer threshold missed the four-metric quality criterion. At comparable conservative removal, physical deletion gave 91.10% reranked top-five coverage. [Conservative results](2026-12-02-sentence-deletion-all-anchors.json) · [Higher-removal results](2026-12-02-sentence-deletion-higher-removal.json)

On a 498-WordPiece passage with eight candidates, the cached updates took 22–28 ms together once the activations were available, or 0.19–0.23 seconds including the forward pass. The intact encoding plus all eight physical re-encodings took 1.29–1.68 seconds on the same CPU. [CPU measurements](2026-12-02-redundant-attention.md)

In the 2012 board minutes, “Approved, 6-0-0.” scored 0.011887 in the final-layer update and fell just below the 0.011907 threshold at anchor 26. A question asked for the New Zealand conference contribution **and how the directors voted**. Its first reranked hit covered both facts in the unpruned index and at the lighter 0.00700004 update threshold. At 0.011907 the reader needed the top five to recover the evidence.

Physical deletion scored the vote at 0.0007358 and the following budget heading at 0.0007236. Raising its threshold from 0.000647476 to 0.00075 removed both units from that passage. The conference question and a second question about a budget increase and its deferral each lost complete first-hit coverage in both ranking modes. Top-five coverage for both survived. These two questions come from the same source, which is why the uncertainty calculation keeps a source's questions together.

## Reproduction

The original all-anchor experiment provides the frozen corpus, queries, MiniLM scores and embedding cache. The runner adds retrieval embeddings for previously unseen passage text, checks the rankings of both controls against every original fold, and grades the returned spans. The report checks coverage of every protected core and computes 2,000 paired source-cluster bootstrap samples, keeping domain weights equal. [Original setup](2026-12-02-sentence-deletion.md) · [Threshold runner](../physical-deletion-thresholds.mjs) · [Report generator](../physical-deletion-thresholds-report.py)

```powershell
$trial = 'benchmarks/.cache/sentence-deletion/a861134f7756095bce9c/all-anchors/physical-thresholds'
$python = 'benchmarks/.cache/attention-refine/python/Scripts/python.exe'
foreach ($fold in 'development','confirmation','fresh','holdout','replication') {
    node benchmarks/physical-deletion-thresholds.mjs $fold
    if ($LASTEXITCODE -ne 0) { throw "Failed on $fold" }
}
& $python benchmarks/physical-deletion-thresholds-report.py $trial
```
