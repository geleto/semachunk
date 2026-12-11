# Core/context weighting and joint re-embedding

Date: 2026-12-01. Follow-up to the [attention gate](2026-12-01-attention-neighbour-gate.md).
This experiment changes only semantic centre ranking vectors. Chunks, displayed passages, queries, structural companions and reranking remain fixed.

**Decision: keep the current 70/30 implementation. No candidate passed the agreed promotion rule; do not advance to full-window prune/refill from this result.** Production code is unchanged and this unsuccessful promotion experiment is left uncommitted.

The development preference for 30% core / 70% neighbours did not generalize reliably: its validation dense complete@5 gain was 0.28pp (paired 95% CI −0.43 to +0.98), and its default-mode change was −0.01pp. The full validation curves show no stable replacement weight.

Embedding exactly the displayed passage, with no separate core contribution, is the positive signal: dense complete@5 rose from 89.50% to 90.61%, a 1.11pp gain (CI +0.49 to +1.83). Its gain over the development-selected simpler 30/70 comparator was 0.83pp (CI −0.19 to +1.91), below the required practical margin and uncertain. With default reranking it gained 0.36pp (CI −0.19 to +0.91). This control was included before validation, although development preferred a blended reader embedding. It merits new validation rather than adoption from these reused folds.

Attention selection did not establish an advantage over simpler selection or random dropping at its selected weights. The vector attention nominee gained 0.22pp over its random mean (CI −0.20 to +0.66); the joint-embedding attention nominee lost 0.08pp (CI −0.47 to +0.28).

## Protocol

- 100 development arms; core weights 100%, 90%, 70%, 50%, 30%, and 0%.
- Vector blend: normalized core plus mean of normalized retained neighbour vectors. Both redistribution and removal-only policies are tested.
- Joint blend: normalized core plus a separately embedded full retained-neighbours/core window. The extended window already contains the core; its coefficient is not an independent amount of contextual information.
- Extended-only is the joint arm with 0% separate core weight.
- Reader control embeds exactly the displayed passage, which may include more than the immediate neighbours. It is a distinct content control.
- Attention and cosine thresholds drop approximately 25%, 50%, or 75% on development. Scores/thresholds are reused unchanged from the prior gate experiment.
- One nominee per family and retrieval mode is frozen on development, with core/current and extended-only controls. No validation tuning.
- Each dense attention nominee has 20 document/endpoint-stratified random gates and an exactly rate-matched cosine gate.
- Whole eligible chunks are used for re-embedding. When no context survives, reuse the core. Inputs above 8,191 embedding tokens fall back to the core and are counted in the cached manifests.
- Primary metric is equal-domain macro complete@5; complete@1 is a guardrail. Intervals use 2,000 paired source-cluster bootstrap replicates within domains.
- Validation uses 2,126 questions across four previously used folds. These are follow-up results, not a new untouched test set.

## Development weight curves

Each cell is dense / default complete@5, in percent. These are development results used for selection; the frozen validation comparison follows.

| Separate core coefficient | Existing neighbour vectors | Joint full-neighbour embedding | Displayed-passage embedding |
|---|---:|---:|---:|
| 100% | 81.30 / 83.66 | 81.30 / 83.66 | 81.30 / 83.66 |
| 90% | 81.30 / 83.66 | 81.30 / 83.66 | 81.30 / 83.66 |
| 70% | 81.89 / 83.61 | 81.89 / 83.66 | 81.27 / 83.66 |
| 50% | 81.95 / 83.64 | 81.89 / 83.53 | 81.30 / 83.59 |
| 30% | 83.16 / 84.85 | 81.89 / 83.66 | 81.35 / 83.71 |
| 0% | 81.92 / 84.31 | 82.51 / 84.28 | 81.30 / 83.56 |

For vector blending, 0% means neighbour vectors alone. For re-embedding, 0% means the extended text embedding alone, which already contains the core.

## Frozen validation results

`keep` is current 70/30; `core` is core-only. `a30` means 30% separate core coefficient; `d25` means a 25% development drop target. `remove` discards a term without increasing the survivor: the dense attention nominee uses 0.30C + 0.35N when one of an original pair survives, or 0.30C + 0.70N for an originally lone neighbour. Each result is normalized. If none survives, use C.

| Arm | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |
|---|---:|---:|---:|---:|
| keep | 68.62% | 89.50% | 70.87% | 90.40% |
| core | 68.65% | 90.08% | 71.10% | 90.29% |
| vector-all-a30 | 68.91% | 89.78% | 71.13% | 90.39% |
| vector-attention-d25-a30-remove | 68.55% | 90.08% | 71.11% | 90.62% |
| vector-attention-d50-a0 | 68.74% | 90.13% | 71.18% | 90.50% |
| vector-cosine-d25-a30 | 68.45% | 89.85% | 71.07% | 90.25% |
| joint-all-a0 | 68.89% | 90.01% | 71.48% | 90.53% |
| joint-attention-d25-a0 | 68.92% | 90.02% | 71.73% | 90.31% |
| joint-attention-d50-a0 | 68.69% | 90.01% | 71.18% | 90.35% |
| joint-cosine-d25-a30 | 68.88% | 90.29% | 71.47% | 90.17% |
| joint-cosine-d25-a50 | 68.38% | 89.87% | 70.92% | 90.27% |
| reader-all-a50 | 69.51% | 89.93% | 71.29% | 90.11% |
| reader-all-a70 | 69.31% | 90.15% | 70.84% | 90.12% |
| joint-cosine-d25-a0 | 68.97% | 90.16% | 71.47% | 90.54% |
| reader-all-a0 | 68.92% | 90.61% | 71.29% | 90.75% |

## Plain weight curves on validation

Descriptive follow-up: these extra reference arms were added after seeing confirmation/fresh outcomes for the original finalists. No nominees or promotion decisions are selected from these curves. All shared arms reproduce the primary run; no new embedding calls were made.

| Method | Separate core weight | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |
|---|---:|---:|---:|---:|---:|
| vector | 100% | 68.65% | 90.08% | 71.10% | 90.29% |
| vector | 90% | 68.41% | 90.11% | 70.95% | 90.28% |
| vector | 70% | 68.62% | 89.50% | 70.87% | 90.40% |
| vector | 50% | 68.39% | 89.55% | 70.90% | 90.18% |
| vector | 30% | 68.91% | 89.78% | 71.13% | 90.39% |
| vector | 0% | 69.03% | 89.99% | 71.17% | 90.51% |
| joint | 100% | 68.65% | 90.08% | 71.10% | 90.29% |
| joint | 90% | 68.48% | 90.15% | 71.09% | 90.28% |
| joint | 70% | 68.44% | 90.31% | 70.87% | 90.26% |
| joint | 50% | 68.53% | 89.78% | 71.07% | 90.10% |
| joint | 30% | 68.81% | 89.99% | 71.65% | 90.32% |
| joint | 0% | 68.89% | 90.01% | 71.48% | 90.53% |
| reader | 100% | 68.65% | 90.08% | 71.10% | 90.29% |
| reader | 90% | 69.57% | 90.16% | 71.07% | 90.28% |
| reader | 70% | 69.31% | 90.15% | 70.84% | 90.12% |
| reader | 50% | 69.51% | 89.93% | 71.29% | 90.11% |
| reader | 30% | 69.40% | 90.18% | 71.62% | 90.10% |
| reader | 0% | 68.92% | 90.61% | 71.29% | 90.75% |

## Attention controls

| Attention nominee / comparator | Dense complete@5 change | Paired 95% interval | Default complete@5 change |
|---|---:|---:|---:|
| vector-attention-d25-a30-remove / vector-all-a30 | 0.30pp | [-0.30, 1.02]pp | 0.24pp |
| vector-attention-d25-a30-remove / matched-vector | 0.21pp | [-0.51, 1.03]pp | 0.36pp |
| vector-attention-d25-a30-remove / random-vector-mean | 0.22pp | [-0.20, 0.66]pp | 0.25pp |
| joint-attention-d25-a0 / vector-all-a30 | 0.23pp | [-0.73, 1.27]pp | -0.07pp |
| joint-attention-d25-a0 / matched-joint | -0.15pp | [-0.48, 0.03]pp | -0.38pp |
| joint-attention-d25-a0 / random-joint-mean | -0.08pp | [-0.47, 0.28]pp | -0.20pp |

Random-seed spread (all 20 seeds; none selected):

| Recipe / mode | Mean complete@5 | Minimum | Maximum |
|---|---:|---:|---:|
| vector/dense | 89.87% | 89.04% | 90.44% |
| vector/default | 90.37% | 89.80% | 90.86% |
| joint/dense | 90.10% | 89.88% | 90.47% |
| joint/default | 90.51% | 90.15% | 90.75% |

## Dense top-five changes by domain

Changes from current 70/30 in percentage points. These use the development-selected dense nominees.

| Domain | Plain vectors | Attention vectors | Plain joint | Attention joint |
|---|---:|---:|---:|---:|
| fiction | -0.13 | -0.13 | 0.39 | 0.45 |
| spoken | 2.11 | 4.21 | 3.16 | 3.16 |
| faq | 0.00 | 0.00 | 0.00 | 0.00 |
| finance | 0.00 | 0.00 | 0.00 | 0.00 |
| government | 0.00 | 0.00 | 0.00 | 0.00 |
| papers | 0.00 | 0.00 | 0.00 | 0.00 |
| boards | 0.00 | 0.00 | 0.00 | 0.00 |

## Development choices

| Family | Dense nominee | Default nominee |
|---|---|---|
| vector-all | vector-all-a30 | vector-all-a30 |
| vector-attention | vector-attention-d25-a30-remove | vector-attention-d50-a0 |
| vector-cosine | vector-cosine-d25-a30 | vector-cosine-d25-a30 |
| joint-all | joint-all-a0 | joint-all-a0 |
| joint-attention | joint-attention-d25-a0 | joint-attention-d50-a0 |
| joint-cosine | joint-cosine-d25-a30 | joint-cosine-d25-a50 |
| reader-all | reader-all-a50 | reader-all-a70 |

## Passage diagnostics with default reranking

Every method returns the same passage for a given chunk. Ranking can change the average length of the returned passages. These diagnostics use the actual returned text; the JSON includes both retrieval modes.

| Arm | First-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |
|---|---:|---:|---:|
| keep | 26.84% | 395.1 | 1918.9 |
| core | 26.93% | 394.3 | 1921.7 |
| vector-all-a30 | 27.28% | 394.1 | 1912.8 |
| vector-attention-d25-a30-remove | 27.21% | 394.0 | 1927.4 |
| vector-cosine-d25-a30 | 27.12% | 394.8 | 1925.3 |
| joint-all-a0 | 27.13% | 393.6 | 1918.7 |
| joint-attention-d25-a0 | 27.33% | 393.5 | 1918.6 |
| joint-cosine-d25-a30 | 27.23% | 393.9 | 1928.3 |
| reader-all-a50 | 27.02% | 394.8 | 1923.4 |
| reader-all-a0 | 26.86% | 393.7 | 1921.3 |

## Cost and reproducibility

- 4,106 new embedding inputs; 2,809,850 provider-reported input tokens in 18 requests, including the drift audit.
- Fresh/frozen vector drift audit: 14 inputs, minimum cosine 0.9999850098.
- Before retrieval, one audit input narrowly missed the initial 0.99999 heuristic (0.999985); the other 13 exceeded 0.9999995. The threshold was amended to 0.9999 before any retrieval outcomes were inspected. The original failed audit is retained; tiny gains should be treated cautiously.
- Aggregate preparation/embedding/evaluation time: 822.9s; largest process RSS 1275 MiB.
- Additional reference-curve process time: 717.1s, with zero new embedding calls.
- Production 70/30 parity checked for every development and validation query, in both modes, including scores, passages and citations.
- Current and core-only controls also reproduce the prior attention-gate study on all 2,884 questions in both modes, with identical returned passages and citations.
- Validation had zero over-limit joint/reader embedding windows. No-context cases use the original core without a provider call.
- Validation checks: production type checks and all 213 tests passed; 18 attention/reweight benchmark checks passed, including direct vector arithmetic, exact all-keep ties, one-neighbour cases, cancellation and provider-limit fallback.
- Core/query vectors and source/chunk geometry match the prior frozen experiment. Cache batch hashes, dimensions and input records are checked before reuse.
- Each API phase has an exact missing-input allowlist and numeric token allowance frozen before requests, under a 20-million-token overall ceiling.
- Run directory: `benchmarks/.cache/context-reweight/9ddba264740c0beb2109`.
- [Machine-readable results](2026-12-01-context-reweight.json) include every development arm, validation fold, random seed, domain and paired comparison.

## Limits

The attention gate still judges whole neighbours from their boundary sentences within a 256-token MiniLM window. It failed the earlier relation-fixture gate. This tests weighting and whole-neighbour selection, not sentence-level prune/refill or longer-context attention.
No new attention inference is needed: this study reuses the frozen query-independent boundary scores. New joint embeddings are computed once per distinct text and shared across all weight values.
A minimum worthwhile dense gain is 1pp complete@5 with a paired interval excluding zero, at most 0.5pp complete@1 loss, and support with default reranking. Similar scores favour the simpler approach.

## Reproduction

Requires the existing frozen corpus/query/core caches, the prior attention-gate artifacts, Node and Python with NumPy. Missing joint embeddings use the existing OpenAI provider credentials; exact input allowances are written before calls and capped by the protocol.

```sh
node benchmarks/context-reweight-run.mjs development candidates
python benchmarks/context-reweight-report.py select benchmarks/.cache/context-reweight/9ddba264740c0beb2109
node benchmarks/context-reweight-run.mjs confirmation final
node benchmarks/context-reweight-run.mjs fresh final
node benchmarks/context-reweight-run.mjs holdout final
node benchmarks/context-reweight-run.mjs replication final
node benchmarks/context-fusion-curves.mjs confirmation
node benchmarks/context-fusion-curves.mjs fresh
node benchmarks/context-fusion-curves.mjs holdout
node benchmarks/context-fusion-curves.mjs replication
python benchmarks/context-reweight-report.py report benchmarks/.cache/context-reweight/9ddba264740c0beb2109
node --test benchmarks/context-reweight-checks.mjs
```
