# Attention context: stopped at the relation gate

**Historical preflight-only report.** The user subsequently requested real retrieval despite this failed prerequisite. The [selective-neighbour experiment](2026-12-01-attention-neighbour-gate.md) records the completed retrieval and weighting comparisons; its conclusion supersedes the stop below for G.

The proposed MiniLM boundary-attention score did not pass the preregistered sanity check. Do not advance this selector to corpus gating, refill, directional windows or production integration. This is a failure of the tested relation heuristic, **not a retrieval result showing that targeted context cannot work**.

The plan was committed as **9874721 — Document attention context experiment plan**. The benchmark implementation and this result are left uncommitted: the user's condition for committing an experiment and proceeding was success.

## Frozen relation check

Before the first model forward pass, freeze 24 paired fixtures: twelve base cases, each in two input-length bands. There are eight tests per family, balanced across whether context precedes or follows the core. Relevant and distractor inputs have exactly matched WordPiece counts and equal boundary distance. Both use the same neutral padding units. No fixture or scoring setting was changed after seeing results.

| Layer pool | Antecedents | Definitions | Exceptions / qualifications | Overall | Decision |
|---|---:|---:|---:|---:|---|
| All six layers | 7/8 | 8/8 | **3/8** | 18/24 | Fail |
| Prespecified upper half, layers 4–6 | 7/8 | 7/8 | **2/8** | 16/24 | Fail |
| Required | ≥5/8 | ≥5/8 | ≥5/8 | ≥18/24 | Also require a majority in each length band |

All-layer wins by input length were 8/12 at 92–104 tokens and 10/12 at 220–231 tokens. The upper-half retry scored 7/12 and 9/12. Length-band checks passed; the family check did not. All layers also failed both lengths of the decorator exception and the child-ticket exception. Symmetric attention was already enabled.

The same 96 scores (24 pairs × two candidates × two layer pools) reproduced exactly in a second run with unchanged fixture inputs. The fixture-input SHA-256 is:

    178cb2ad977fa6589d8fcade0c372530a3eaceae36e4d127aead9b885334d13a

These are synthetic sanity cases, not independent retrieval samples: the two lengths reuse twelve base cases. They cannot estimate the retrieval benefit or failure rate. They do show that the implementation failed the agreed prerequisite. The strongest pair involved a padding unit in only one of 48 inputs, so padding winning the maximum does not explain most failures.

## What was verified

- Pinned model: `dbernsohn/all-MiniLM-L6-v2-onnx`, revision `65821ebb10175e899c85de85789694e29222a8e5`; Transformers.js `4.3.2`, native CPU, fp32, four threads, batch size one. The benchmark-local lockfile pins transitive dependencies.
- All six attention outputs had shape `[1, 12, W, W]`, with finite nonnegative values. The short-input contract's worst row-sum error was `2.22e-7`. The native export worked; no PyTorch fallback was necessary.
- Development replay used **66 sources, 871 semantic cores and 758 questions**. All 66 sources matched the historical merge-only snapshot's chunk geometry and per-input vector digests exactly.
- The all-keep adapter reproduced the public scorer's ordered hits, full passage objects and citations for every development question in dense and actual default-reranked search, with score tolerance `1e-10`. Reranking received the original query text and operated on the full candidate pool.
- There were **381 eligible physical boundaries**, of which **380 were scorable** at 256 WordPieces including specials. One required edge-unit pair was too long; its prescribed behavior is keep. No core lacked units.
- Endpoint eligibility was asymmetric on 122 boundaries. Another 62 had two active endpoints with different coefficients. Ordered signatures and physical occurrences are retained before embedding-text interning.
- Unit covers included 8,179 sentences, 433 headings, 282 terminal paragraphs, 21 atomic code units and 89 atomic tables. Every assembled corpus boundary input passed full-text tokenization parity.
- **Zero new embedding tokens and zero embedding-provider calls.** Historical banks were read-only. An embedding miss stops with a missing-input artifact.

The full-core census is separate from edge-gate eligibility:

| Development core size, WordPieces including specials | Value |
|---|---:|
| Median | 199 |
| 90th percentile | 506 |
| 95th percentile | 524.5 |
| Maximum | 7,356 |
| Fits 256 | 509/871 (58.4%) |
| Fits 512 | 794/871 (91.2%) |

Fitting a core is not the same as having room for a complete context unit. The later full-window candidate/capacity census was deferred when the relation gate failed. These development-only measurements do not support assuming a fixed WordPiece/cl100k inflation ratio or extrapolating to all 315 sources.

The final fixture run used 49 forwards, including the contract check: 1.51 seconds inside the model and 2.76 seconds including aggregation/loading from cache. Observed model-process peak RSS was 334 MiB. Census completion RSS was 1,109 MiB; it is a checkpoint measurement, not a sampled peak. These synthetic timings are not a corpus-cost projection. No corpus attention inference was run after the failed gate.

Attention mass excluded by the scoring mask varied with layer and input length: approximately 11–46% for relevant short fixtures and 9–41% for relevant long fixtures. The JSON contains each layer's mean. This supports measuring the proposed normalization's behavior; it does not establish the cause of the failed exception tests.

## Zero-cost retrieval controls

Both controls keep the same displayed passages, structural companion, paragraph/section terms, query vectors and source-original search pools. “Drop” removes all eligible neighbour contributions from the semantic centre term; it is not a core-only reader.

Domain-macro percentages on development:

| Scoring | Keep: complete first | Drop: complete first | Keep: complete in five | Drop: complete in five |
|---|---:|---:|---:|---:|
| Dense | 59.67 | 59.13 | 81.89 | 81.30 |
| Default reranking | 62.87 | 62.25 | 83.61 | 83.66 |

Paired source-cluster bootstrap, 2,000 samples within domains, seed 20261129:

| Drop minus keep, percentage points | Estimate | 95% interval |
|---|---:|---:|
| Dense complete first | −0.54 | [−1.70, +0.16] |
| Dense complete in five | −0.59 | [−2.00, +0.06] |
| Default complete first | −0.62 | [−1.76, +0.16] |
| Default complete in five | +0.05 | [−0.10, +0.30] |

Neither control establishes a worthwhile improvement. Dense complete-first changed on only six questions: keeping won two, dropping won four. The keeping wins had complete evidence in the core once and in other displayed context once. The dropping wins split two and two. Dense complete-in-five changed on two questions: keeping won one with evidence split between core and context; dropping won one with evidence inside returned cores. Raw query counts and domain-macro deltas need not have the same sign.

This diagnostic is too small to decide whether neighbours mainly supply answer coverage or interpretive context. It also cannot determine whether selective removal would help. The interval above describes the observed all-drop contrast; it is not a minimum detectable effect for an unrun attention mask. Formal power for that comparison is deferred because no selector passed.

## Implementation and checks

The implementation is confined to `benchmarks/`. It includes the immutable runtime/protocol fingerprints, read-only vector replay, a benchmark adapter around the production scoring functions, mixed-unit edge assembly, the pinned model runtime, frozen fixtures, control evaluation and reporting. Production code, root dependencies and public API are unchanged.

`doc.nodes` already snapshots visible parser structure before semantic merging and materializes internal headings. G uses that projection only inside existing chunks; it does not traverse into unseen context. Capturing omission barriers from the transient tree remains required before full-window expansion. This implementation must not be reused as a full-window candidate enumerator.

Validation:

- `npm test`: type checks and **213 tests passed**.
- `node --test benchmarks/attention-context-checks.mjs`: **11 benchmark checks passed**.
- Direct weighted-vector checks cover every mask on a repeated-text fixture, original lone-neighbour weights, and removal without coefficient redistribution.
- Dedicated checks cover asymmetric eligibility, all-identical suppression, physical occurrence identity, Markdown/list/quote gaps, HTML entities, non-BMP text, atomic code/tables, no skipping non-fitting units, meaningful punctuation/operators and intentional tokenization-parity failure.
- Public-scorer replay and repeated model scores passed as described above.

No attention threshold calibration, cosine/random gate comparison, nominee selection, non-development outcome evaluation, semantic-only attention diagnostic or A/B/C implementation was attempted after the stop. There is no successful attention experiment to commit or promote.

## Review disposition

This accounts for the supplied Claude initial/follow-up, Gemini and Codex reviews. Deferred experiments remain in the committed guide; none are silently presented as completed.

| Review finding | Resolution and evidence / reason |
|---|---|
| MiniLM capacity, training length, tokenizer inflation | Accepted explicit G=256/A=512 budgets and measured WordPiece census. Corrected the training claim to 128; wrapper truncation and positional capacity are separate. No assumed 10–25% inflation. Full-window spare-context census deferred after the failed selector check. |
| ONNX output uncertainty; Python-first or longer-context model | Pinned and tested the actual six attention outputs successfully. A mandatory runtime switch is unnecessary on this evidence. Alternative model selection is deferred to a new protocol; it would change the tested hypothesis. |
| Prior context results and optimistic expected gains | Guide includes corrected historical comparisons and separates ranking/display effects. Ran current keep/drop controls. Neither historical selection arms nor this small diagnostic proves a denoising benefit. |
| Detectable effect and wide intervals | Reported the observed paired intervals. Deferred a formal attention-specific power calculation: its query discordances do not exist because the selector failed preflight. |
| Ranking text versus displayed evidence | Kept G's reader fixed and graded actual citations; added core/context evidence locations. Restricting future selection to displayed text would exclude the proposed distant-context mechanism, so the guide instead requires visibility diagnostics. Future direct/50–50 reader-embedding arms are deferred with A. |
| Directional attention misses qualifications | Accepted symmetric scoring and explicit exception fixtures. Symmetry alone was insufficient: exception wins were 3/8 and 2/8. No claim that a direction is mathematically unable to see later text. |
| Attention sinks, proximity, length and maximum-over-units bias | Implemented punctuation/special masking, strict matched-distance/length fixtures, the single upper-layer retry and excluded-mass diagnostics. The gate failed. Corpus retention/distance/core-count diagnostics are deferred with calibration. Renormalization, different pooling, selected heads and leave-one-out hidden-state influence were not added after seeing failures; each would need a newly frozen test. |
| Overfitting from large parameter/weight grids | Reduced and froze choices in the guide/protocol. No threshold search, head search or fixture edits after failure. No claims of independent confirmation on previously used folds. |
| Stage complexity and redundant core weight | Guide stages G then A/B/C, uses equal shares among distinct contexts, and identifies mixture coefficients as vector weights, not semantic-content percentages. Only G preflight/control machinery was implemented; later machinery lacks a passing selector. |
| One-sided/entire-neighbourhood branch discontinuity and discarded candidates | Guide explicitly retains the user's never-revisit rule, defines pending versus discarded units, permits unseen opposite-side exploration and deduplicates final inputs. These are deliberate reach/cost tradeoffs; no directional code was built without evidence for it. |
| Mixed prose, headings, lists, code, tables and JSON | G uses a tested non-overlapping parser-unit cover with verbatim gaps; code/tables stay atomic and internal headings remain visible. No invented sentence splits. JSON remains out of scope. Standalone headings as added candidates and omission-barrier capture belong to deferred A. |
| Separators, offsets, Unicode and Markdown markers | Implemented exact gap/unit coverage, two-newline joins and parity assertions for every assembled input; dedicated markup/Unicode tests pass. Disagree that all list/quote markers are necessarily outside leaves: current terminal paragraphs can include them, so projection uses their actual spans. |
| Prefix and tighter embedder-limit rules | Fixed empty prefix in this protocol. General prefix support and custom tighter embedder limits are deferred; they are unnecessary for G, which creates no embedding inputs. Final-input deduplication is specified for A/C. |
| Attention memory and batching / breadth-first passes | Batch size one; release outputs immediately and measure model RSS. Breadth-first refill batching is deferred because refill was not justified. |
| Primary combined score and semantic-only attenuation diagnostic | Preserved the combined scorer and default reranking, including original query text. Semantic-only attention ranking is deferred because no attention retrieval arm ran. The guide corrects “42.5% maximum” to one default case. |
| Asymmetric eligibility, duplicate keys and random-mask strata | Derived occurrence contributions from actual compiled sides; corpus and dedicated tests confirm asymmetric/unequal endpoint classes. Protocol uses ordered `(leftWeight,rightWeight)` signatures. The proposed unordered-stratum claim of preserving every endpoint's coefficient is incorrect: aggregate stratum totals, not each core's retained weight, are preserved. Random shuffling remains unimplemented because calibration was stopped. |
| Per-window matched budgets leak attention's volume allocation | Guide separates independently calibrated aggregate controls from the attention-dependent per-window diagnostic. Both are deferred with A. |
| Exact edge-fill loop and punctuation definition | Implemented required edge units, shorter-side-first expansion, left ties, spare borrowing, and no skipping. Applied Unicode punctuation classification with explicit meaningful-symbol/operator exceptions; `%` is punctuation, not Unicode category S. Tests pass. |
| Frozen B/C thresholds and unpruned/nearest/cosine comparisons | Guide fixes A thresholds through B/C, with matched unpruned and independent cheap controls. G also freezes drop targets and twenty random seeds. These comparisons were not run because both permitted relation scorers failed. |
| Location/API and simplicity | Benchmark-local dependency only; no library option or new strategy. Deferred API integration, model alternatives and multi-pass machinery until a validated benefit justifies them. |

## Reproduction and next decision

From the repository root, with the existing frozen corpus/embedding banks:

```powershell
npm ci --prefix benchmarks/attention-context-runtime --no-audit --no-fund
node --test benchmarks/attention-context-checks.mjs
node benchmarks/attention-context-preflight.mjs
node benchmarks/attention-context-fixtures.mjs
.\benchmarks\.cache\semantic-python\Scripts\python.exe benchmarks/attention-context-report.py benchmarks/.cache/attention-context/ecf8da3a09db8cba0a90
```

Use the artifact directory printed by preflight if benchmark/runtime/protocol contents change. Missing historical inputs stop rather than regenerate. The Python reporting environment needs NumPy. The first model/tokenizer run downloads the pinned public files; subsequent runs use the local cache.

Machine-readable evidence: [2026-12-01-attention-context.json](2026-12-01-attention-context.json). The fixtures and their length-matched distractors are in [attention-context-fixtures.json](../attention-context-fixtures.json); decisions and limits are in [attention-context-protocol.json](../attention-context-protocol.json).

The open decision is whether to pursue a **new selector hypothesis**. Keep these failures as regression cases, use fresh relation cases to evaluate changes, and freeze the new choice before retrieval. A cosine-only gate is a cheaper independent diagnostic of selective removal using the existing vectors; a different attention model or scoring rule needs its own preflight. Do not relax this gate or build refill/directional machinery on the failed score.
