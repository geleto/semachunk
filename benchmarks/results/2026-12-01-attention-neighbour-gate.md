# Selective neighbour gating and single-survivor weights

**The real retrieval experiment found a small dense-retrieval gain, but no demonstrated benefit from attention-guided selection over cheaper removal. Default reranking did not improve.** Keep the current production behavior; do not advance this result to A/B/C or commit it as a successful experiment.

This follows the user's explicit instruction to run retrieval despite the [failed synthetic sanity check](2026-12-01-attention-context.md). The earlier fixture failure remains a diagnostic. It was not used to stop this run.

## What actually ran

Keep the original semantic chunks, displayed passages, structural companion, paragraph/section terms and query vectors. Use attention to keep or remove existing previous/next neighbour contributions to the ranking key. Reuse cached embedding vectors; no text was re-embedded.

The classifier reads a source-ordered **256-WordPiece boundary window**, including special tokens, from the edges of the two whole chunks. It judges the contribution of the whole neighbour vector. Its score is the strongest cross-unit pair's symmetric, length-normalized attention, averaged across all six layers and twelve heads of the pinned MiniLM export. The upper-layer pool was not added to a retrieval grid.

When one of an original pair of neighbours survives, test these coefficients before final L2 normalization:

| Policy | Core | Surviving neighbour |
|---|---:|---:|
| Remove only the discarded term | 0.70 | 0.15 |
| Redistribute the neighbour share | 0.70 | 0.30 |
| Equal shares | 0.50 | 0.50 |

Each component vector is normalized first. Originally lone neighbours retain the production 0.70/0.30 blend. Two retained neighbours retain 0.70/0.15/0.15; no retained neighbours use the core. Thus all-keep is exactly the current scorer under every policy.

On **758 development questions**, compare nine attention arms and nine full-vector cosine arms: the three policies at development-calibrated drop targets of 25%, 50% and 75%, plus always-keep and always-drop. Freeze nominees by dense complete-in-five, then complete-first within the specified 0.15-point tolerance, then simplicity/less pruning. Evaluate the attention nominee against all twenty fixed random seeds; never select the best random seed.

The frozen attention choice was **50% development dropping and equal shares**. Its threshold was `1.003774933405299`. The cosine choice was 25% dropping and equal shares, threshold `0.4777960527705401`. Always-keep was the development-selected simpler comparator. No settings were changed after looking at non-development outcomes.

## Weighting results

Development complete-in-five, domain-macro percentages; always-keep was **81.893%**:

| Attention drop target | Remove only | Redistribute | Equal shares |
|---|---:|---:|---:|
| 25% | 81.272 | 81.272 | 81.299 |
| 50% | 81.299 | 81.299 | **81.946** |
| 75% | 81.299 | 81.299 | 81.920 |

Increasing the survivor's weight mattered in development. Equal shares at the 50% target recovered about 0.65 points relative to removal-only, but exceeded the current scorer by only **0.053 points**. Its development first-hit coverage was 59.720% versus 59.667% for current scoring.

This selects a setting to validate; it does not establish 50/50 as generally optimal. The other weighting choices were not selected using validation outcomes.

## Frozen validation

**2,126 questions from 249 non-development sources**, using original search pools. These folds have been used in earlier studies: this is reused validation, not independent confirmation. Metrics below are domain-macro percentages, recomputed after pooling validation questions within each domain.

| Ranking key | Dense first | Dense five | Default first | Default five |
|---|---:|---:|---:|---:|
| Current neighbour blend | 68.62 | 89.50 | 70.87 | 90.40 |
| Drop all neighbour contributions | 68.65 | 90.08 | 71.10 | 90.29 |
| **Attention gate, selected weights** | **68.55** | **90.09** | **70.74** | **90.33** |
| Frozen cosine gate | 68.39 | 89.47 | 70.82 | 90.26 |
| Cosine matched to attention's actual drop count | 68.31 | 89.80 | 71.16 | 89.97 |
| Mean of twenty matched random gates | 68.72 | 89.93 | 70.87 | 90.52 |

The matched-cosine row is a label-free diagnostic using attention's weighting policy. It does not replace the independently calibrated cosine nominee.

Paired source-cluster bootstrap, 2,000 replicates within domains, seed 20261129:

| Attention minus comparator | Dense complete-in-five change | 95% interval |
|---|---:|---:|
| Current scorer | +0.59 points | [−0.05, +1.36] |
| Drop all | +0.01 points | [−0.59, +0.64] |
| Frozen cosine | +0.62 points | [−0.02, +1.38] |
| Rate-matched cosine | +0.29 points | [−0.29, +0.90] |
| Random mean | +0.17 points | [−0.21, +0.61] |

The first-hit change against current scoring was −0.07 points, interval [−0.57, +0.43]. With default reranking, the complete-in-five change was **−0.07 points**, interval [−0.63, +0.44].

Random-seed dense complete-in-five ranged from **89.49% to 90.55%**; attention's 90.09% is inside that range. Random masks preserve drop counts within each document and ordered original endpoint-weight signature, and use the same weighting rule. They do not preserve every core's survivor count or its final mixture coefficients. Approximately 70% of scorable boundaries were in strata with both keep and drop decisions; small or uniform strata could not be randomized.

The preset success criteria were not met: neither development nor pooled validation reached the one-point practical gain, and the validation intervals did not establish an advantage over current scoring or random selection. The nearly identical always-drop result is additional evidence against paying for this particular attention gate. It is not a reason to promote always-drop from validation.

## Variation and diagnostics

Attention minus current scoring, percentage points:

| Fold | Dense first | Dense five | Default five |
|---|---:|---:|---:|
| Confirmation | +0.19 | +0.94 | +0.06 |
| Fresh | −0.08 | +0.12 | +1.10 |
| Holdout | −0.65 | +1.28 | −1.38 |
| Replication | 0.00 | +1.97 | +0.22 |

The pooled result is not the arithmetic mean of these fold macros. Across validation, dense complete-in-five gained on eleven questions and lost on eight. Almost all the macro gain came from the spoken/meeting domain: +4.21 points there, −0.065 points in fiction, and no complete-in-five change in the other domains. This concentration and the small number of changed questions limit confidence.

Representative changes:

- Gain: the Welsh Baccalaureate employment question in `qmsum-test-13/5`; complete evidence was in returned cores, without overlap with a dropped neighbour of the changed hits.
- Loss: “What did Snorro give to Harold?” in `the-dwarfie-stone/75`; evidence overlapped a neighbour whose vector contribution was dropped.
- Loss: the childcare-delivery capacity question in `qmsum-val-11/5`; winning baseline evidence was split between core and displayed context, and overlapped a dropped neighbour.

The reader was unchanged in every arm. These span-overlap observations are descriptive; they do not prove which removal or weight change caused an outcome.

The semantic-only diagnostic reran full ranking and overlap suppression on semantic candidates, rather than filtering combined top-five results. Pooled validation moved from **66.72/91.42** first/five to **67.29/91.72** with attention. The top-five change was +0.30 points, interval [−0.28, +0.92]; the frozen cosine nominee reached 91.89%. The structural companion therefore does not by itself explain the missing attention advantage.

Frozen thresholds produced attention drop rates of 50.0%, 53.3%, 47.9%, 48.7% and 40.8% on development, confirmation, fresh, holdout and replication respectively. The result JSON includes rate-matched cosine diagnostics, retention/score/excluded-attention-mass summaries by input length, survivor counts, seed variation, shared-search diagnostics, per-domain results, F1 and passage lengths. Exact per-boundary decisions are in the fingerprinted cache artifacts. Boundary causes remain explicitly unknown where cached geometry cannot distinguish semantic cuts from merge-size limits.

## Integrity, cost and status

- **315 sources and 5,103 semantic cores**, matching historical source hashes, chunk geometry and per-input vector digests.
- **2,671 eligible physical boundaries; 2,667 scorable.** Four overlong edge pairs stayed kept in all selective arms.
- **690 cores** had exactly one of an original pair retained under the attention nominee and therefore received the experimental single-survivor weighting.
- **2,672 model calls**, including five contract checks; about **198 seconds** inside the model. Preparation, candidate sweeps, controls and diagnostics took about **16 minutes** across the recorded executions.
- Maximum observed inference-process RSS: **1,158 MiB**, within the two-GiB limit. Batch size one; tensors released after aggregation.
- **Zero new embedding tokens and zero embedding-provider calls.**
- All-keep matched public ordered hits, passages and citations in dense and actual default-reranked search for all **2,884 questions**. Reranking received query text and recomputed normalization on each arm's full candidate pool.
- **213 existing tests plus type checks passed; 15 benchmark checks passed.** The new checks cover all survivor policies against direct vector fusion, cached/uncached query equivalence, threshold ties, ordered-stratum randomization and matched-cosine drop counts.

The plan's previously deferred G calibration, random controls, frozen validation, semantic-only diagnostic and changed-evidence analysis are now implemented and run. The earlier review dispositions still apply to A/B/C: no refill, directional windows, new embedding inputs or public API were added. Benchmark dependencies remain local, and production code/root dependencies are unchanged.

The original plan commit remains `9874721`. This implementation, protocol amendment and results remain uncommitted because the conditional success criterion was not met. Do not advance to A/B/C automatically on this result. A sentence-level pruning experiment would test a different mechanism and needs its own frozen protocol and embedding allowance.

## Reproduction

From the repository root with the existing frozen corpus/embedding banks:

~~~powershell
npm ci --prefix benchmarks/attention-context-runtime --no-audit --no-fund
node --test benchmarks/attention-context-checks.mjs
node benchmarks/attention-context-gate.mjs development candidates
.\benchmarks\.cache\semantic-python\Scripts\python.exe benchmarks/attention-context-gate-report.py select benchmarks/.cache/attention-context/f0a58d8b169a53d93017
node benchmarks/attention-context-gate.mjs development final
node benchmarks/attention-context-gate.mjs confirmation final
node benchmarks/attention-context-gate.mjs fresh final
node benchmarks/attention-context-gate.mjs holdout final
node benchmarks/attention-context-gate.mjs replication final
.\benchmarks\.cache\semantic-python\Scripts\python.exe benchmarks/attention-context-gate-report.py report benchmarks/.cache/attention-context/f0a58d8b169a53d93017
~~~

Use the printed run directory if implementation/protocol/runtime fingerprints change. Missing historical embeddings stop the run. Cached attention scores include exact token membership, model/tokenizer revisions, runtime lock and scoring-kernel identity. The JSON records frozen selection, data/artifact digests and reporting-code identity.

[Full machine-readable results](2026-12-01-attention-neighbour-gate.json) · [Protocol](../attention-context-protocol.json) · [Runner](../attention-context-gate.mjs)
