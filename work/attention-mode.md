# Attention-selected context: implementation and experiment guide

**2026-12-01 experiment amendment:** after the synthetic relation check failed, the user explicitly requested the actual selective-neighbour retrieval experiment and testing weights when only one neighbour survives. Treat those fixtures as a recorded diagnostic, not a stopping condition for G. Freeze all-six-layer scoring; development drop targets are 25%, 50% and 75%. When one of an original pair survives, compare normalized 0.70-core/0.15-neighbour, 0.70/0.30 and 0.50/0.50 mixtures. Originally lone neighbours and all-keep scoring remain unchanged. Freeze attention/cosine nominees on development, then run all twenty matched random seeds and reused validation without retuning. This amendment overrides the earlier fixture prerequisite for G only; later A/B/C work still needs evidence from retrieval.

Keep the existing semantic chunks and test whether attention-selected surrounding sentences improve their retrieval. Run the query-independent experiment in `benchmarks/`; leave `src` and library dependencies unchanged until validation justifies integration. Freeze the current runtime and use the corpus/replay conventions in [headed-scopes.mjs](../benchmarks/headed-scopes.mjs) and grading in [structural-merge-budget.py](../benchmarks/structural-merge-budget.py). Older neighbour studies provide scoring patterns, not a runnable baseline for today's uncapped cores. Settings below are experimental, not production defaults.

Write new artifacts under `benchmarks/.cache/attention-context/`, keyed by protocol, runtime and data fingerprints. Treat historical study artifacts as read-only.

Use an empty `chunkPrefix` for these runs and verify that frozen/cached inputs match. Defer general prefix support; do not assemble a prefixed `chunk.text` into the middle of a context window.

Freeze this baseline explicitly; do not inherit the older study's 1,024-token reader setting:

| Setting | Initial experiment |
|---|---|
| Chunking | Current merge-only semantic layout, 512-token merge target, threshold 0.15, `joinParagraphs: true`; unchanged 256-token structural companion |
| Reading/search | `maxPassageSize: 512`, `neighbors: 1`, `limit: 5`, `distinct: true`; current paragraph/section defaults, no document term |
| Embeddings | `text-embedding-3-small`, 1,536 dimensions; frozen query vectors and `cl100k_base` chunk/reader sizing |
| Data | Existing source/question manifest and folds from the [merge-only study](../benchmarks/semantic-merge-only-protocol.json); semantic-supported text, Markdown and HTML only |

The reader's 512-token target does not truncate oversized semantic cores. The selector's separate WordPiece budgets are defined below. JSON mode and a new public API are outside this experiment.

Earlier results justify a small pilot, not a predicted win. At cutoff 0.15, the historical shared-search comparison was **37.6/68.5** complete-first/top-five for the 30% neighbour blend versus **38.7/67.7** for whole-window embedding. Selective similarity-based context also had losses; neither comparison tests attention pruning. [Neighbour study](../benchmarks/results/2026-11-27-neighbor-threshold.md) · [Corrected context study](../benchmarks/results/2026-11-27-context-mixtures.md)

## 1. First experiment (G): gate the existing neighbour vectors

Test whether removing selected neighbour contributions reduces noise. Keep chunks, displayed passages, query vectors, structural companion and other scoring terms fixed. Gate only neighbours already eligible under the current scorer, including its reading-budget and hard-scope checks. Add no new text or embedding inputs. This probe reads edge slices for classification; it does not replace or truncate the stored core or neighbour embeddings.

### Weights and controls

Mirror `compileIndex`'s endpoint eligibility and `sides` suppression in the benchmark adapter, retaining neighbour occurrence indices before text interning. No `sides` means no gated contribution, including when every eligible neighbour has the core's embedding key. If `sides` exists, preserve every original contribution, even one sharing the core key. Identical vector keys do not identify physical neighbour occurrences. Assert equivalence against the current scorer. [Eligibility](../src/document-index.js)

Assign 0.15 to each original neighbour occurrence in a pair, or 0.30 to an originally lone neighbour. For each semantic boundary `(i, i + 1)`, record the ordered endpoint signature `(wLeft, wRight)`, with 0 for an inactive endpoint. Eligibility and coefficients can differ across endpoints. Score a boundary if either endpoint is active; share its keep/drop decision but apply it only to existing contributions. Let g be 1 for keep and 0 for drop, with individually normalised vectors:

```text
v = unit(0.70 × C + sum(originalWeight(N) × g(N) × N))
```

With no retained neighbours use C. Do not transfer a dropped coefficient to the survivor or core; normalise the resulting vector. The all-keep adapter must reproduce the public scorer's ordered hits, text and citations, with scores within `1e-10`; retain its arithmetic/tie order rather than accepting ranking drift as rounding. This removal-only policy is separate from the later four-window fusion.

| Arm | Rule |
|---|---|
| Always keep | Existing 70/30 scoring |
| Always drop | Core-only term; other scoring terms stay fixed |
| Attention gate | Keep a neighbour when its boundary score clears the threshold |
| Cosine gate | Gate using the existing full core/neighbour vectors' cosine |
| Random gate | Shuffle attention keep/drop decisions among scorable boundaries within each document and ordered endpoint-weight signature, using seeds 1–20 |

This preserves unique-boundary drop counts and aggregate coefficient totals per stratum, not each chunk's retained weight. Keep left/right orientation in the signature and report strata too small or uniform to randomise. All selective arms leave unscorable boundaries unchanged. Calibrate attention/cosine thresholds to 25% and 50% drops among scorable boundaries on development and freeze them. Report both scorable and all-eligible rates; if validation rates diverge, add a diagnostic cosine mask at attention's observed drop count, breaking score ties by a fixed hash of boundary identity. This label-free diagnostic never replaces the frozen cosine nominee. Do not attribute different drop rates to selection quality.

### What attention reads

Build one source-ordered window per eligible boundary from verbatim edge slices of the two chunks, using section 4's mixed-core units, internal headings and gap handling. Use **256 WordPieces including the two special tokens**. Place the last left unit and first right unit initially; if their rendered input exceeds 254 content tokens, mark the boundary unscorable and keep it. Expand outward within the two chunks, one whole unit at a time, preferring the side with fewer retained selector tokens, ties to the left. Count gap text and separators in the assembled input. If the preferred side's next unit cannot fit, block that side and try the other; never skip a unit or truncate. Stop when neither side can expand.

For each cross-boundary sentence/unit pair, average its two directional normalised-mean attention scores, then take the strongest pair as the boundary score. Freeze the layer pool using section 5's relation fixtures before calibration. A boundary with no valid scored token pair is unscorable and stays kept. This is a relation heuristic, not a claim that one attention direction necessarily misses following exceptions or qualifications.

Cache scores by exact token input, unit membership, model/tokenizer/runtime revisions and scoring settings. Reuse a symmetric boundary score for both adjacent cores when their inputs match. This is at most two boundary evaluations per core, often fewer unique calls. The limitation is explicit: a short edge sample judges a whole neighbour vector.

### Preflight, diagnostics and decision

- Verify cache coverage, source/geometry hashes and an always-keep replay against the frozen public runtime first. Check the historical study snapshots and embedding banks used by `headed-scopes.mjs`; similarly named cache directories alone prove nothing. Freeze one cache precedence and vector-byte digest per embedding input so all arms use identical vectors. Set the new-embedding allowance to zero; missing entries stop the run with a missing-input manifest, without network regeneration.
- Census eligible and scorable boundaries with the tokenizer. Full-core fit is not required for this edge-sampling probe. Run the model-output check in section 3 and relation fixtures before corpus inference. Time a small representative batch before projecting cost from unique inputs; do not assume a ten-thousand-window or minutes-on-CPU estimate.
- On development only, compare always-keep/core-only wins and losses, then gate outcomes. Locate cited evidence in the core, neighbour, both or elsewhere using actual displayed spans. Evidence location is diagnostic, not proof that pruning will help or hurt. Record one-/two-neighbour cases, unscorable inputs and known semantic-cut/merge-budget reasons; scope boundaries are exclusions, not gate drops. Leave unavailable boundary causes labelled unknown.
- Use the metrics and validation rules in section 7. Require a worthwhile gain over always-keep, improvement over cosine sufficient to justify extra inference, and evidence of selection benefit over rate-matched random controls including seed variability. Prefer cosine when scores are similar.

A negative result rejects this tested whole-neighbour gate, not sentence-level denoising or discovery of non-adjacent context. Decide whether the later experiment is worth pursuing from its own mechanism and cost evidence. A positive result does not require shipping a new chunking strategy; the change is to ranking only.

Sections 2–8 specify the later full-window experiment. Its whole-core preservation, 512-token budget and refill rules do not apply to the edge-sampling classifier above.

## 2. Fixed behaviour for the full-window experiment

- Construct the original chunk through the existing semantic merging. Preserve it verbatim in every context window.
- Select whole surrounding sentences in source order. Context can supply a definition, antecedent, exception or qualification; it need not have high embedding similarity to the core.
- Never revisit discarded sentences. Rescore retained sentences when new text enters the window. Source cursors only advance.
- Use up to four embeddings: **C** = original core, **M** = centred window, **B** = backward window, **F** = forward window.
- Replace only the semantic-layout core/neighbour scoring term with the experimental vector's query cosine. Keep the structural companion, paragraph/section scores, reading passages, overlap filtering and citation grading fixed. The existing `chunk.embedding` remains the core embedding. [Scorer](../src/document-index.js)

Store each selected unit's source identity and UTF-16 spans separately from its embedding input. Candidates may extend beyond the fixed reading passage within the hard scope. Grade only displayed evidence and report selected-context visibility for first/top-five hits; do not silently restrict selection to the displayed passage.

## 3. Model, boundaries and limits

The **selector** scores units for pruning. Use the fp32 [MiniLM attention export](https://huggingface.co/dbernsohn/all-MiniLM-L6-v2-onnx) on native Node CPU through a benchmark-local Transformers.js installation. Pin model/tokenizer/runtime revisions and load the model once after tokenizer preflight.

Before implementing corpus inference, inspect the pinned graph and run a short input: require `attentions.0` through `attentions.5`, each shaped `[1, 12, W, W]`, with finite nonnegative values and unmasked row sums approximately 1 in evaluation mode. If the export fails this contract, use benchmark-local PyTorch with the same checkpoint/tokenizer, eager attention, evaluation mode and `output_attentions=True`; recheck inputs/outputs and pin that runtime before continuing. Do not build a second runtime or custom export unless this fallback is needed.

Set the initial full-window selector budget to **512 WordPiece tokens including special tokens**: 510 content tokens with this tokenizer's single-sequence `[CLS]`/`[SEP]` template. The earlier edge gate uses 256. Disable silent truncation. The 512 setting is the model's position limit, not the sentence-transformers wrapper's default 256-token truncation. Fine-tuning used 128-token sequences; that is not our input budget. Check relation quality in representative inputs below and above 128/256 tokens, up to each experiment's limit. Accepting 512 tokens is not evidence of useful attention at that length: reconsider the model if context capacity or relation quality fails preflight. [Configuration](https://huggingface.co/dbernsohn/all-MiniLM-L6-v2-onnx/resolve/main/config.json) · [Model card](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)

Count assembled inputs with this tokenizer. If the whole core fills or exceeds the budget, reuse its existing embedding. Do not infer fallback rates from the repository's cl100k token counts. Full fp32 attention output alone occupies about 18 MiB at 256 tokens and 72 MiB at 512; start at batch size one, release tensors after aggregation, and measure peak memory before batching.

Apply all three constraints:

| Constraint | Rule |
|---|---|
| Hard boundaries | Reuse the chunker's authored scopes and omission barriers. Do not treat similarity cuts or merge-size limits as context barriers. |
| `maxDistanceTokens` | On the immutable chunking source view, count `view.slice(candidate.start, core.start)` before the core, or `view.slice(core.end, candidate.end)` after it, using the selector tokenizer without special tokens. Include intervening whitespace, discarded text and the whole candidate; do not sum separately tokenized sentences. These bounds are source-view offsets, distinct from raw citation offsets and rendered input offsets, especially for HTML. Preserve all three mappings. |
| `maxPassesPerWindow` | Limit score-and-prune passes separately for M, B and F. With allowance P, at most 3P selector passes are possible per core. |

Branches inherit the original distance origin. Start with `maxDistanceTokens = 1024` per side. Stage A has one M pass and no branches; B uses three M passes; C allows three passes for each of M/B/F. These fixed starting limits prevent an open-ended sweep. [Merge boundaries](../src/hierarchy.js)

Capture omission ranges and authored barriers from the transient parser tree before semantic traversal mutates it; save them with the frozen geometry. `doc.nodes` omits skipped nodes, and the reader's scope map covers sections/articles/records only. Do not infer omissions from arbitrary citation gaps or treat every propagated `blocked` ancestor as an omitted range. The benchmark can use the existing parser capture hook. [Parser capture](../src/structured-chunks.js) · [Node projection](../src/document.js)

## 4. Construct the windows

Build one deterministic unit list from the captured parser tree in source order: skip omitted nodes; materialise headed containers' own heading spans; keep code/table nodes atomic; otherwise descend through existing children and emit terminal content spans. Do not invent splits or use synthetic retrieval-only nodes. Markdown list/quote paragraphs can be terminal units with their markers already included. Use the same non-overlapping cover for mixed cores and boundary samples, never both a parent and its descendants. Include internal headings in core/sample membership, but exclude standalone headings from added full-window candidates.

Join retained source units and the untouched core with `\n\n`, including across pruned gaps. Identify occurrences by source positions and exclude candidates overlapping core spans. Keep an ordered unit list and a cursor on each side. The sentence rules below also apply to atomic units.

For full windows, a cursor points to the next unit not yet admitted. Advance it only when that unit enters a scored window. A unit that merely fails to fit remains pending: retry it after pruning or in a directional branch. Only a scored-and-rejected unit is permanently discarded. Non-fitting units cannot be skipped; record capacity stops separately from exhausted source and hard barriers.

Project non-overlapping unit spans into the untouched `chunk.text` and partition it into alternating gap/unit slices that cover every UTF-16 position exactly once. Preserve markers, whitespace and synthetic rendering text in gaps; do not reconstruct the core from leaf text. For edge sampling, attach each leading/inter-unit gap to the following unit and the trailing gap to the last unit, producing contiguous verbatim edge slices.

Encode every gap, unit and join separator without added special tokens, concatenate their IDs and add the single-sequence template once. Only unit tokens receive scoring membership; gap/separator tokens remain in the input and token budget. Check equality with full assembled-text tokenization for every input, plus lists/quotes/Unicode/markup fixtures. A mismatch stops the run for a mapping fix; do not count it as a normal model fallback. Complete string coverage alone does not guarantee tokenization parity.

### Centred window

1. Start with the core. Fill with the nearest whole sentences on both sides. Prefer the side with less retained context in selector tokens; break ties toward preceding text. If that side's next sentence cannot fit, try the other side. Let either side use spare space.
2. Score the assembled window and prune context below the selected threshold. Never prune the core.
3. Fill freed space with unseen sentences beyond the cursors, retaining source order. Do not skip over a non-fitting next sentence to reach a shorter one farther away.
4. Repeat, rescoring all retained context together with new text. Stop after pruning when no next eligible sentence fits, the allowed source is exhausted, or the pass allowance is reached.

On reaching the pass allowance, return the last scored/pruned window. Do not refill it with unscored text. If nothing can be added initially, use the core without a selector call.

### Directional windows

If the entire permitted neighbourhood fitted in the initial centred window, use C and the finished M only. This intentionally prioritises extra reach over enumerating directional views; crossing the fit boundary can change the active windows and their weights. Record which regime applies. Otherwise:

- Seed B with M's retained preceding sentences followed by the core; resume the preceding cursor. The core stays last.
- Seed F with the core followed by M's retained following sentences; resume the following cursor. The core stays first.
- Run the same prune/refill rule independently, with each direction's own pass allowance. Never reintroduce sentences discarded by the centred pass.

Avoid duplicate work. If M is one-sided, its matching directional seed is identical to M. Skip that pass when no unseen sentence can be added. The opposite seed is the bare core: run it only if an unseen sentence can fit beside the core. For example, a sentence excluded by the centred window's occupied space may fit once the other side's context is removed.

A pass-limit stop needs the same check: even a seed identical to M can continue if unseen text still fits. Add that text before another selector call; do not rescore an unchanged duplicate merely because it has a directional name.

A distinct directional seed is scored even when no new sentence initially fits: its attention input differs from M, and pruning may make room. Continue under the ordinary stop rules. Accept this path dependence: survivors can be rescored in a different input, but earlier rejections remain final to bound exploration.

## 5. Sentence scoring

Use symmetric attention for both selectors, initially averaging all heads and six layers. Either unit can supply the link, including a following qualification referring back to the core. Exclude padding, special-token IDs and tokens without unit membership from scoring. For other vocabulary pieces, strip a leading WordPiece `##`; exclude an empty remainder or one matching `/^\p{P}+$/u` unless it contains a character from the fixed keep-set `%‰‱-/*&#@_\:!?`. Unicode symbols such as `$`, `=`, `<`, `>` remain eligible; `%` is Unicode punctuation and needs its explicit exception. Keep the complete model input and negation words. Do not renormalise excluded mass. Discard context candidates with no scored tokens; an unscorable gate boundary stays kept.

Treat an indivisible core unit as one sentence for pooling. For core sentence c and candidate sentence s, let A be the averaged attention matrix and W the actual unpadded input length, including special tokens:

```text
pairScore(c, s) = W / 2 × (
    mean(A[i, j] for i in tokens(c), j in tokens(s))
  + mean(A[j, i] for i in tokens(c), j in tokens(s)))
sentenceScore(s) = max(pairScore(c, s) for c in coreSentences)
```

This removes the raw sum's mechanical length bias and gives uniform attention a score of 1. It does not remove all length, punctuation or distance effects; taking a maximum gives cores with more units more opportunities for a high score. Retain whole sentences at or above a fixed calibrated threshold; allow all or none to survive. Ignore core units with no scored tokens; if the whole core has none, fall back to C.

The gate uses the normalised mean. The full-window pilot tests it and the same formula replacing each directional mean with its strongest three links' mean, using fewer if necessary. The strongest-link scorer can favour longer units through extra opportunities for peaks. Keep all-head averaging, core-sentence maximum and symmetry fixed. If an experiment's initial scorer(s) fail the relation fixtures, allow one prespecified retry using only layers 4–6 (`attentions.3`–`.5`) from the same outputs. Freeze one passing layer pool before threshold calibration/retrieval; do not carry both pools into a parameter grid or search individual heads.

Calibrate up to three global thresholds per scorer on development-only Stage A windows, targeting approximately 25%, 50% and 75% aggregate candidate-token retention. Count candidate tokens before scoring-mask exclusions; exclude core/special tokens from this retention denominator. Full input budgets still include gaps/separators. Use `score >= threshold`, never split equal-score ties to hit a target; choose the closest attainable rate, preferring more retention on equal error. Freeze numeric thresholds before retrieval comparisons. Reuse A's selected threshold and layer pool through B/C; the targets describe the first pass, not refill's final volume. Apply the same tie rule to gate calibration, reporting actual rates.

For independent Stage A controls, calibrate a global cosine threshold and one fixed nearest-fill fraction per retention target on development. Give both the same automatic exclusion of candidates with no scored tokens, so attention cannot win merely through this filter. Nearest fill takes a prefix of the remaining deterministic fill order within that fraction of each window's initial context tokens. Freeze these settings; neither control sees attention's per-chunk decisions. Report aggregate retention after whole-unit rounding. Separately, for the attention finalist, match each window's retained-token ceiling to diagnose sentence choice at equal volume. Label this an attention-dependent selection diagnostic, not an independently deployable baseline or test of adaptive volume allocation.

Before model scoring, freeze 24 synthetic/development relation fixtures per experiment: eight each for antecedents, definitions and exceptions/qualifications, balanced across source order and input-length bands (G: up to 128 and 129–256; A adds 257–384 and 385–512). Each pairs relevant context with an equally close, length-matched distractor. The sanity gate requires at least 18 strict wins overall, at least five in each family and a majority in each length band; ties fail. Never rewrite failing fixtures after viewing scores. This checks selector behaviour, not retrieval quality.

Report overlap with nearest selection and score/retention by distance, input length, core-unit count and core-token fraction; for the gate, also use cross-boundary pair count. Measure excluded attention mass by layer/input length. Correlation alone is not failure: relevant context can be nearby. If both the default and bounded layer retry fail the fixtures, reconsider the selector instead of building refill machinery.

## 6. Embed and combine

Embed each distinct final window through the existing `embedBatch` provider, using the same prefix/input policy as the core. Batch and cache exact inputs, keyed by embedding-model identity/settings. Preserve per-occurrence source metadata even when identical texts share a vector.

Use the benchmark's fixed `text-embedding-3-small` provider and existing long-input handling. Check its own tokenizer/limit on final rendered inputs. Mark an unsupported context window unavailable before weighting; do not substitute C as an extra context component. Deduplicate final embedding inputs, then use C if no context remains. Record fallbacks and defer generic context-trimming policies for other providers.

Individually L2-normalise C and available context vectors. For the initial experiment, reserve half the mixture for the core and share half equally among distinct active contexts:

```text
v = unit(0.5 × C + 0.5 × mean(active context vectors))
```

Omit windows identical to the core and duplicate final inputs; prefer M, then B, then F for provenance. Use C if no context remains or the combined vector has zero norm. One context gets 50%, two get 25% each, and three get one-sixth each. If M duplicates B while F is distinct, M and F have equal weight. Every window contains the core, so these are vector coefficients, not percentages of semantic information. Cache components; defer configurable weights until evidence warrants a separate comparison.

Store the experimental key per chunk occurrence. Do not overwrite a shared core-text embedding: identical cores in different locations can receive different context.

## 7. Experiment sequence and shared evaluation

Run the neighbour gate first. Freeze a protocol manifest when implementation starts: runtime/data/vector identities, query/source IDs and folds, fixture definitions, settings, seed/tie rules and the criteria below. All calibration and nomination use development only. The full-window census must not reject a gate that only reads edges.

Initial decision rules (percentage points, not relative percentages):

- Select one attention nominee and one independent cosine nominee by development complete@5. Apply a 0.15-point near-tie tolerance to complete@5, then complete@1; prefer lower implementation/inference cost, then less pruning among remaining ties. Keep all random seeds; never nominate the best seed.
- A worthwhile improvement is at least 1.0 point in complete@5 over the strongest relevant simpler comparator, with no more than 0.5 points lost in complete@1. For G this includes always-keep, core-only and cosine; for A it includes unpruned/reader/nearest/cosine controls and the current scorer; B/C must also improve on the preceding stage. Freeze the strongest simpler comparator's identity on development. G must also beat the mean of its 20 random controls; report seed variability separately.
- Development criteria permit the next experiment, not adoption. On validation require the same practical gain and paired 95% intervals excluding zero against both the primary comparator (G: always-keep; A: matched unpruned; B/C: preceding stage) and the frozen strongest simpler comparator. For G also test the paired difference from per-question mean random outcomes. Wide intervals are inconclusive. Report per-domain regressions and secondary comparisons without selecting replacements from validation.
- Initial selector budget: at most 60 minutes per development stage and 2 GiB peak process RSS, batch size one. Use the planned representative timing sample to project corpus cost; stop and reassess if limits would be exceeded. G has zero new embedding tokens. For later stages, census unique uncached embedding inputs and freeze their numeric token allowance before provider calls; do not allow unplanned inputs.

0. **Tokenizer-only preflight.** Census frozen cores at 256 and 512 WordPieces: fallback, spare tokens, fitting candidates on each side, and atomic-unit barriers, by domain/core length. The full-window experiment uses 512. Estimate detectable effects from development paired outcomes with source clustering and stated discordance assumptions. Stop if no core can admit context; otherwise report coverage and power limits. Do not rechunk or omit difficult cases to manufacture eligibility.
1. **A — one fill and one prune.** Pass the model-output check and relation fixtures, then compare passing scorers on the same nearest-fill input. The primary comparator is that exact **unpruned window**, with identical eligibility/fallback rules and the same 50/50 C+M fusion. Also embed each semantic candidate's frozen reader-rendered `hit.passage.text`: compare its direct cosine and its 50/50 blend with C. This no-selector baseline can differ from nearest fill; reuse exact cached inputs and report new embedding cost. It belongs here, not in the zero-new-embedding gate. Include independent nearest/cosine controls; reserve attention-matched per-window ceilings for the finalist diagnostic. Keep core-only/current 70/30 references. All corpus questions remain in the primary metric, including those affected by selector fallback. No refill or directional code is needed yet.
2. **B — refill.** Add the cursor loop after A passes the advancement criteria. One exception permits a bounded probe when relation checks pass and A loses at most 0.15 points in complete@5 and 0.5 in complete@1 against the frozen simpler comparator, even if A's gain is below 1.0: A cannot test discovery beyond the initial window. Use only the fixed three-pass/1,024-distance setting. Compare with A and matched unpruned fill, reporting actual scanned/retained tokens; stop expansion without a worthwhile benefit.
3. **C — directional windows.** Add B/F only if refill earns its cost. Compare C+M with the four-component rule at fixed coefficients. The unpruned control uses the same fill/branch rules with pruning disabled, so it makes no selector calls; its inability to free space is part of the comparison. Do not add a limit/weight sweep to this first experiment.
4. **Freeze and validate.** Freeze nominees and controls before non-development evaluation with `rerank: false`, then replay them with default reranking. The existing confirmation/fresh/holdout/replication folds have been used in earlier studies: label these results **reused validation**, not independent confirmation. New tuning after inspecting them requires fresh validation documents; claims of independent confirmation also require fresh data.

Keep chunks, query vectors, original search pools and candidate passages fixed; report shared-pool results separately. Preserve stable candidate tie order and the production 75% overlap suppression. With cached query vectors, default reranking must receive `queryText: originalQuestion`; otherwise the public API silently skips it. Recompute the production BM25/dense standardisation over each arm's full candidate pool before selecting hits. Raw structural terms stay fixed, but their normalised reranked scores need not. [Search pipeline](../src/document-index.js) · [Reranker](../src/bm25.js)

Match controls on candidate scope, source-distance limit and input ceiling, using section 5's distinct retention policies. Do not invent model passes for controls that need none. Reuse the canonical citation grader, equally weighted domain aggregation and paired source-cluster bootstrap (2,000 samples, seed 20261129); keep the corpus's question/source equivalence handling. [Benchmark conventions](../benchmarks/README.md)

Primary metric: complete cited-answer coverage across the first five hits in the combined index. For the dense semantic-only diagnostic, rerun ranking and overlap suppression on semantic candidates; do not filter the combined top five. Keep other dense terms unchanged and report the centre term's coefficient before reranking. It depends on contained/ancestor terms; 42.5% is one default case, not a universal maximum. [Score composition](../src/document-index.js)

Report first-hit coverage/F1, passage lengths, selector calls/time/peak memory, examined/retained tokens and embedding tokens. Report selected-source-span overlap with the fixed passage and the fraction of first/top-five hits with partly or wholly undisplayed context. Inspect changed rank-one hits for evidence present only in selected, undisplayed text. Include fallback, barrier and limit-hit rates, mean/p95 costs and paired source-level uncertainty.

Prefer the simpler method when scores are similar. Record representative wins/losses, exact configurations, source/model revisions, cache identities and reproduction commands. Require measurable selection benefit beyond distance/length and the matched unpruned comparator before expanding the implementation.

## 8. Required checks

For the gate, verify all-keep/all-drop equivalence, asymmetric eligibility, ordered 0/0.15/0.30 endpoint signatures, identical-text suppression and occurrence identity, original lone-neighbour weighting, one survivor from a pair, deterministic edge filling, unscorable-keep fallback, shared boundary scores, stratum-preserving random masks and zero embedding calls. Replay the public scorer in dense and actual reranked modes, including stable hit/citation identity. Validate independently before the full-window checks below.

- Core text is verbatim, context remains in source order, and no hard boundary or source-distance limit is crossed. Captured omissions block traversal; ordinary citation gaps do not invent barriers.
- Two-sided overflow exercises multiple refills; a non-fitting pending sentence can enter after pruning, while discarded sentences never return in any branch.
- Both one-sided cases skip duplicate work, including when pruning creates the one-sided result.
- An unseen opposite-side sentence that cannot fit M but can fit beside the bare core is examined by its directional pass.
- Pass-limit termination preserves only scored text and handles possible directional continuation correctly.
- Entire-neighbourhood fit, one-unit overflow, bare core and oversized core take their specified paths without unnecessary calls.
- Repeated sentences, non-BMP Unicode, lists/quotes, noncontiguous joins and mixed atomic/prose cores preserve every core character, source spans and tokenization parity without overlapping unit membership; headings follow policy and the empty-prefix guard is enforced. Check punctuation, percent signs, operators and WordPiece continuations against the scoring mask.
- Independent controls never consume attention's per-window budgets. B/C reuse A's numeric threshold and layer pool.
- Embedding deduplication, missing/duplicate windows, provider-limit fallback and final vector weights follow section 6.
- Selector calls stay within the pass allowance. The unchanged-scorer control reproduces the frozen runtime; structural companion geometry and displayed passages remain fixed. Reranking receives query text and recomputes score normalisation per arm; semantic-only diagnostics repeat dense ranking and overlap suppression on the full semantic candidate set.

Implement checks with their stage: cursor and directional cases are required only when B and C are built. The first implementation deliverable is the frozen protocol, baseline/cache adapter, shared token/model checks and G runner/report. Do not implement A/B/C machinery as a prerequisite for G. Library integration and its API remain deferred until validation succeeds.

## 9. Requested follow-up: weights and re-embedding

Before deciding whether to pursue full-window attention, revisit the fusion itself. The user requested this after the real neighbour-gate run: compare core weights of 100%, 90%, 70%, 50%, 30% and 0%, with both ordinary adjacency and the frozen attention/cosine gates.

Compare weighted existing neighbour vectors with a joint embedding of the retained previous chunk, core and retained next chunk. Blend that joint embedding with the original core; its zero-core endpoint tests the extended embedding alone. Include a separate control that embeds exactly the reader's displayed passage. Keep chunking, reader passages, queries and the structural companion fixed.

For vector gating, test redistribution of the whole context share and removal of only the rejected contribution. With no retained neighbour, reuse the core. Use whole eligible chunks for joint embedding, preserve their source order, and reuse the core on provider overflow. Do not silently truncate the embedding input.

The bounded grid, selection rules, random controls, drift audit and API allowances are in [context-reweight-protocol.json](../benchmarks/context-reweight-protocol.json). Freeze nominees on development before the existing non-development folds; report these as reused validation. This follow-up authorizes new embedding calls for exact allowlisted inputs, under a numeric allowance frozen before each phase. It does not authorize advancing to prune/refill solely because a different blend wins.

Completed: [weighting and re-embedding results](../benchmarks/results/2026-12-01-context-reweight.md). No candidate passed the promotion rule. Keep the production 70/30 implementation and do not advance to prune/refill from this result. Re-embedding the exact displayed passage is a promising reference for new independent validation; attention selection did not show a supported advantage over its controls.

## 10. Requested follow-up: ordinary sliding windows

The active benchmark compares semantic reader passages with ordinary 512-token windows at a fixed 256-token stride under the same authored structural boundaries. Embed and return exactly the same window text. Evaluate pure window retrieval, then add the same structural companion to both arms. The current settings are in [window-baseline-protocol.json](../benchmarks/window-baseline-protocol.json), version 2.

Completed: [sliding-window results](../benchmarks/results/2026-12-02-window-baseline.md), covering 758 development questions and 2,126 reused validation questions. The count-matched control has 4,032 validation windows versus 4,125 semantic windows, with similar coverage and overlap. Dense top-five coverage is nearly tied (88.06% versus 87.84%), but ordinary placement has lower dense first-hit coverage and lower default-reranked top-five coverage. It does not meet the predefined non-inferiority margins. The standalone stride control is worse in window-only retrieval despite 27.7% more windows; its strict token ceiling also changes oversized-passage handling.

The shared structural companion makes the point estimates much closer. These results establish neither a safe ordinary-window replacement nor a large contribution from semantic anchoring in the combined index. No production change, success commit or advancement to attention pruning follows from this comparison. Keep the artifacts for review; the post-hoc coverage and oversized-passage diagnostics do not retune the fixed experiment.

At the user's request, the count-matched arm was subsequently removed from the executable benchmark, its protocol and report generator. The linked version-1 results remain historical. The comparison also mixes semantic placement with sentence preservation; a sentence-aligned sliding-window control has not been implemented or run.

## 11. Requested follow-up: threshold-based preview pruning

Test sentence attention on the existing preview while preserving the semantic core verbatim. A context sentence survives when its score reaches a global attention threshold. A preview may keep all, some or none of its removable context. The user explicitly rejected per-preview retention quotas; no fixed percentage or forced survivor is used. Test thresholds 0.5, 1, 1.5 and 2 on development, then freeze one numeric threshold for validation.

Embed and return the retained text consistently. Compare with the unpruned preview, removing all scorable context, and an independently selected cosine threshold. Additional cosine-rate and twenty random controls match the attention arm's aggregate retained volume without using query labels; they are diagnostics, not per-preview quotas or independent deployable strategies. Keep the structural companion fixed and evaluate window-only and combined retrieval in dense and default-reranked modes.

The pinned selector reads the complete preview only when it fits its native 512 WordPieces; longer previews remain unchanged in every arm. Report this coverage limit, all/none/partial retention, relation fixtures, source-cluster uncertainty and the amount of evidence removed from returned passages. The [preview-pruning protocol](../benchmarks/preview-prune-protocol.json) records the threshold correction, exact controls, budget and success criteria. No refill or directional expansion is part of this test.

Completed: [threshold-based preview-pruning results](../benchmarks/results/2026-12-02-preview-prune.md). Development selected the global attention threshold of 0.5. On 2,126 reused validation questions, window-only dense complete@5 fell from 87.84% to 87.33%; default-reranked complete@5 fell from 91.09% to 89.73% (change -1.36 points, paired 95% interval [-2.83, -0.22]). These are equally weighted domain averages. Attention beat the independently selected cosine gate, but did not establish a benefit over volume-matched random pruning or the unpruned preview. The structural companion reduced the differences without producing a top-five gain.

Of 4,125 validation previews, 1,021 were eligible for pruning; 1,244 exceeded the selector limit and 1,860 had no removable context. The attention threshold kept all removable context in 735 eligible previews, some in 275, and none in 11. The resulting 85.48% token retention was observed, not prescribed. Restoring the original text at unchanged attention-selected ranks recovered evidence for five of nine dense top-five losses and three of ten reranked losses. This diagnoses removed evidence without changing the primary grading.

The five benchmark checks pass, and the unpruned baseline reproduces the historical hits, scores and domain metrics. No candidate passed the frozen success criteria. Keep the unpruned preview as the experimental reference; leave this unsuccessful experiment uncommitted and do not advance to refill, directional windows or production integration from this result.

Follow-up: [inspection of attention decisions](../benchmarks/results/2026-12-02-preview-attention-inspection.md) replays 35 previews and all eleven drop-all cases. Several removals discard clearly related material; some anchors are fragments such as “Or” or a bare figure pointer. A controlled 144-forward probe shows that adjacent distractors outscore separated relevant sentences in all twelve relation pairs at each of three tested input lengths. This raw attention density needs calibration for placement and length before treating a global threshold as a relatedness decision. The earlier fixture win count measured ordering, not successful keep/drop decisions at the chosen threshold.

The 512 limit is architectural capacity, including two special tokens; it is not a claim that MiniLM's sentence-embedding fine-tuning used 512-token passages. Both attention directions are already scored. Q and K determine the attention probabilities; V is used inside the encoder but is not directly included in the pruning statistic. A further bounded experiment should separate weak-anchor protection, attention-score calibration, and projected-value contributions. The inspected validation examples are diagnostic material, not new independent confirmation. No retrieval improvement or production change follows from this inspection alone.

## 12. Requested follow-up: directions, values and calibration

The user authorized the broader comparison and emphasized that learned proximity may be useful. Keep uncorrected attention as a control. The [refinement protocol](../benchmarks/attention-refine-protocol.json) freezes 178 development configurations: all fifteen quarter-step mixtures of forward, reverse and maximum scores; later-layer pools; special-token/content normalization; projected-value magnitudes and vector contributions; partial/full length and distance corrections; and conservative weak/structured-anchor guards. Every retention decision remains a global threshold, never a per-preview quota.

Expose V and the output projection from the same pinned ONNX model without changing its parameters or operators. Check unchanged outputs and projection reconstruction at 8, 128 and 512 positions, then reproduce every cached original attention decision. Reuse the prior preview geometry, query vectors, retrieval/reranking code and canonical grader. Batch development retrieval, select one nominee per family, test guards on the selected scorer, and freeze the final nominee before reused validation. Report all families, matched-volume random/cosine diagnostics and which earlier failure decisions changed; only the frozen primary nominee can satisfy the success rule. The inspected validation cases cannot become independent confirmation.

Completed: [directional and value-aware results](../benchmarks/results/2026-12-02-attention-refine.md). Development selected the stronger of the two directed scores, averaged over the last three layers, at threshold 0.5. The weak/structured-anchor guards did not improve development selection. On 2,126 reused validation questions, the frozen nominee's window-only dense complete@5 was 87.48% versus 87.84% unpruned: -0.36 points, paired 95% interval [-0.80, -0.02]. Default-reranked complete@5 was 90.15% versus 91.09%: -0.94 points, interval [-2.41, 0.01]. The structural companion narrowed the differences but produced no top-five improvement.

The nominee retained 94.72% of removable context, versus 85.48% for the old attention rule. It kept all context in 877 eligible previews, some in 144, and none in zero; these are observed threshold decisions, not quotas. Matched random pruning retained 94.68% and scored 87.55% dense complete@5. The nominee's difference from random was -0.07 points, interval [-0.50, 0.31]. Restoring original text at unchanged nominee-selected ranks recovered evidence for four of nine dense top-five losses and two of three reranked losses.

The secondary comparisons do not establish an alternative winner:

- Reverse-only attention over all layers at threshold 0.35 gave a first-hit trade-off: dense complete@1 rose from 59.32% to 60.12%, but complete@5 fell to 87.66%; reranked complete@1 rose from 62.11% to 62.91%, while complete@5 fell to 90.94%. The dense first-hit gain's interval [-0.02, 1.94] includes zero and is largely driven by one additional finance answer in the equally weighted domain average. This was not the frozen overall nominee, and it did not meet the top-five improvement criterion.
- The geometry nominee used only partial length normalization, with no distance boost. It reached 60.23% dense complete@1 but 87.65% complete@5. The model supplies attention probabilities; the existing multiplication by input length is our heuristic, so not all observed length dependence comes from training.
- Projected-value magnitudes, normalized value shares, and projected vector contributions reached 87.50%, 87.36%, and 86.81% dense complete@5 respectively. None justified additional complexity. A [separate development screen](../benchmarks/results/2026-12-02-value-threshold-probe.md) added cutoffs 2, 4, and 8 for mean/max vector contributions because their numeric scale is larger. Heavier pruning worsened top-five coverage; it did not pass the predeclared condition for further validation.
- Adding the weak-anchor guard to the frozen nominee raised dense complete@5 to 87.79%, still below unpruned; the structured guard produced the same retrieval scores. Both reached 90.30% reranked complete@5. Development contained only nine eligible weak anchors and no eligible structured previews, limiting guard selection evidence.

The [decision inspection](../benchmarks/results/2026-12-02-refined-attention-inspection.md) explains the directional asymmetry and repairs. Among 87 originally removed units in the selected diagnostic sample, 28 had only the reverse score above 0.5, 15 only the forward score, and 44 neither. For units after the core, the corresponding one-direction counts were 17 versus two. The new nominee restored 61 of those 87 units, including the Go contribution procedure, Vue Composition API explanation, Tai appearance evidence and the QA method's result. It still retained the greeting and removed the Pandoc command under the fragment “Or”; a weak-anchor guard fixes that individual case. These judgments do not replace the retrieval evaluation or turn the inspected examples into independent validation.

The three refinement checks pass. All 1,187 full-window feature passes reproduced the original attention scores within 4.7e-15; model outputs, projected-value arithmetic, original rankings and citations were verified. The final development replay also reproduced all sixteen controls, family nominees and guard variants exactly. A report-only NumPy-boolean export error was corrected after selection; the original selection code was preserved by its hash, and the selection functions and decisions were verified unchanged.

No candidate passed the frozen success criteria. Retain the unpruned preview as the experimental reference, leave the unsuccessful experiments uncommitted, and do not advance to refill, directional windows or production integration from these results. The sharper attention rule repairs several examples, but does not demonstrate useful query-independent denoising over retaining the complete preview.

## 13. Clarified objective and keep-all audit

The user clarified the objective: remove as much unnecessary context as possible without harming retrieval quality, to make room for additional context. Future pruning experiments should maximize recovered model-token capacity subject to a quality constraint, then evaluate refill. The earlier retrieval-gain requirement and less-pruning tie-break did not optimize that objective. This changes the design of the next experiment; it does not retroactively change frozen selection rules or make an earlier result successful. Retention remains threshold-based and may be all, some or none, never a per-window quota. Before running a new experiment, freeze its quality margins, capacity objective and validation procedure; a nonsignificant quality loss alone is not evidence of no harm.

Completed: [audit of keep-all windows](../benchmarks/results/2026-12-02-kept-context-review.md). Review covered every context unit in 28 eligible keep-all previews (four per domain), plus one separately reported, previously discussed greeting example. The sample was selected by metadata and seeded hashes before reading its text; it is not weighted by corpus frequency. The qualitative review was not blinded to available source questions and evidence overlaps. Overflow and no-context fallbacks were excluded from the population of 877 eligible keep-all previews.

Conservative manual deletion candidates occurred in eight of the 28 sampled previews: fourteen units, freeing 195 WordPieces after rendering, or 6.01% of sampled context and 1.84% of total sampled inputs. Savings were concentrated: one meeting preview could shrink from 498 to 383 positions by removing courtesy, turn management and a repeated question. Other examples include an exact duplicate company address, a sign-off, a rhetorical summary and a repeated age limit. Many other windows reasonably retain context containing qualifications, instructions, table values or narrative facts. These figures describe the sample, not the corpus, and the proposed deletions have not been re-embedded, reranked or refilled.

The targeted greeting example could free 54 WordPieces (511 to 457), or 43 while protecting every unit overlapping annotated evidence. Its greeting scores 2.115, above two useful GCSE explanations scoring 0.760 and 0.664. Cached pairwise scores establish that the greeting dominates both directions for every substantive pairing under the current last-three-layer pool. No nonnegative mixture of forward, reverse and maximum scores can remove that greeting while retaining those explanations with a single keep-above threshold. A common window-length multiplier cannot change this within-window ordering; its calibration effect is across windows of different lengths.

Two limits need separate treatment. Obvious noise also occurs inside the protected core, including UI text, ceremonial thanks and transcription annotations; this audit did not remove any core text. Some broad gold evidence spans include courtesy text, so strict character-coverage grading can penalize removing filler even when factual content remains. Keep that metric reported and audit answer preservation separately; do not relabel evidence to favor compression or infer that previous retrieval losses were harmless. Preserve speaker attribution and cross-boundary dependencies, including apparently generic sentences referenced by the core.

For the next experiment, include a simple duplicate/filler baseline and measure actual freed WordPieces alongside retrieval quality, before and after refill. Do not treat all off-core topics as disposable or assume a higher attention threshold solves the observed ordering failures. The audit establishes missed opportunities, not a validated no-loss compressor. No production change or successful-experiment commit follows from this diagnostic.

All 14 proposed deletions in the stratified sample had two-way attention at the 0.5 cutoff. Summing the core's forward attention over each candidate and measuring the change to the core after masking each candidate both agreed with the review on 36/45 within-window comparisons. Per-word measures agreed on 21–22/45. Physically deleting an earlier sentence also changes core token positions. The CPU probe of a 498-WordPiece window with eight candidates took 1.29–1.68 seconds for full re-encodings and 0.19–0.23 seconds for one forward and eight final-layer connection updates. These measurements motivated the retrieval comparison in section 14. [Sentence ablations and timing](../benchmarks/results/2026-12-02-redundant-attention.md)

## 14. Sentence deletion before refill

Score each removable unit against its own semantic core and delete every unit below the method's score threshold. The same threshold can keep all context in one passage and remove all of it in another. Apply the decision at every semantic anchor, even when two cores expand to the same starting passage. Deduplicate the finished passages by source spans. Verify that every semantic core remains completely covered by at least one indexed passage.

The pruning-only benchmark compares total forward sentence attention, a cached final-layer value update, full re-encoding with a sentence masked at its original positions, and full re-encoding after physically deleting it. Length is the control. Embed and return the pruned text, measure space actually freed after rendering, and grade strict evidence coverage against the unpruned window. [Experiment and measurements](../benchmarks/results/2026-12-02-sentence-deletion.md)

Keep the unpruned semantic-anchored passage. On 2,126 reused validation questions, the frozen total-attention threshold freed 1.94% of removable context and lowered dense first-hit coverage by 0.89 points. The higher-removal masking threshold freed 33.43% and lowered reranked top-five coverage from 91.09% to 88.86%. Conservative physical deletion met all four 0.5-point quality bounds as a secondary comparison. It freed 1.67%, entirely after the core, for an average of 3.2 WordPieces per eligible anchor and an additional full encoding per candidate. These results give little space for refill at the tested quality margin.

Six higher physical-deletion thresholds freed 2.20–11.11% of eligible context on the same validation set. Every increase missed the dense first-hit quality bound. At threshold 0.0011, removing 4.35% preserved both top-five measures within the half-point bound and lowered dense first-hit coverage by 2.26 points. The cheaper final-layer update used one intact encoding per window and lowered reranked top-five coverage from 91.09% to 89.49% at 1.76% removal. The unpruned passage remains the reference for retrieval. [Physical-deletion threshold sweep and final-layer comparison](../benchmarks/results/2026-12-02-physical-deletion-thresholds.md)

## 15. Selecting context from 1,024 tokens with 8-bit ModernBERT-base

Keep the ordinary 512-token chunk context window when the caller can consume 2,048 tokens across five hits. On 2,126 historical validation questions, it returned complete evidence within that budget in 87.29% of reranked searches. A 1,024-to-512 selector using two-way attention reached 86.54%. A trained sentence scorer selected on development reached 84.59%, a change of −2.70 percentage points against ordinary 512 (paired 95% interval −5.98 to −0.11). The trained scorer freed 78.04% of the removable context in the wider input and brought in text from outside ordinary 512 at 1,682 of 2,676 eligible anchors. Neither selector passed the success criteria. On 49 separate paper questions the trained scorer recovered one extra budgeted top-five answer and two fewer first-hit answers.

If the caller primarily reads a single hit, unpruned 1,024 deserves separate consideration. It raised reranked first-hit coverage from 62.11% to 67.21% on the historical questions. Its unrestricted top-five coverage was 91.49% versus 91.09% for ordinary 512, and its budgeted coverage was 81.23%. The 8-bit encoder ran on the local CPU at 2.93 seconds per distinct candidate window and peaked at 1.58 GiB of resident memory. [Experiment, paired comparisons and individual decisions](../benchmarks/results/2026-12-03-modernbert-base-int8.md)
