# Inspection of preview attention decisions

The current attention score is not a reliable relatedness test. Several removals are plainly unwarranted, and a controlled probe shows a strong preference for nearby text even when it is unrelated. The arithmetic and cached decisions reproduced exactly; this is a problem with the scoring design and its anchors. The negative retrieval result remains valid for that design, but does not settle whether a better selector could improve retrieval.

This is a post-hoc investigation of run `cecd7f418421921b6975`, not a new retrieval benchmark. No threshold, original artifact, production code or embedding was changed.

## Window and model

The selector is a small bidirectional MiniLM encoder, with six layers, twelve heads, and 384 hidden dimensions. The pinned model configuration has `max_position_embeddings: 512`; its tokenizer has `model_max_length: 512`. We allow all 512 positions, including `[CLS]` and `[SEP]`, leaving at most 510 text WordPieces. Short previews use their actual length, without padding to the ceiling. Longer previews are kept unchanged, not truncated. This tokenizer differs from the cl100k tokenizer used to size reader previews.

Architectural support is different from validation at that length. The upstream model card documents sentence-embedding fine-tuning at 128 tokens and default sentence-transformer truncation at 256 WordPieces. Calling 512 the “native window” was technically about capacity, and should not have implied that this attention heuristic was validated for 512-token passages. [Upstream model card](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)

Length alone does not explain the failures: all eleven previews where every removable unit was discarded contained only 30–94 WordPieces. The Vue and Pandoc failures below used 173 and 126 respectively.

## What the score measures

For each core unit and context unit, the current score:

1. Averages all cross-unit token-pair attention probabilities across twelve heads and six layers.
2. Averages the two attention directions.
3. Multiplies by the actual input length, so completely uniform attention would score 1.
4. Takes the strongest relationship to any individual core unit.

Keep a context unit if that score is at least 0.5. This is an attention density, not a probability that the text is related. A high score can come from local or grammatical connections, and a real relationship can be diluted by the averaging.

“Core to context” describes attention rows: core queries attend to context keys and read their values. The reverse direction has different queries, keys and normalization. Both directions come from the same forward pass and are not redundant.

## Examples and qualitative judgments

We replayed 35 previews from 23 sources: all eleven drop-all validation previews, the first keep-all and keep-some example per domain in frozen source order, and changed previews associated with the previously recorded retrieval gains/losses. All 288 context-unit scores matched their cached scores within `1e-6`. This deliberately selected sample is not an estimate of corpus-wide decision accuracy.

| Decision | Example | Scores and judgment |
|---|---|---|
| Kept all | Open IE paper `1704.04452`, core 48 | Kept implementation, deduplication, filtering and output-count details, scores 0.713–1.320. Sensible: these explain the extraction method in the core. |
| Kept all | College-career page, core 15 | Kept advice to find careers matching the reader's interests, score 0.770. Sensible continuation of the core's discussion of career choices. |
| Removed all | Tax-benefits page, core 8 | Removed a generic introduction to highlights, score 0.396. Defensible: it adds little information to the core's reference to IRS Publication 970. |
| Removed all | Go FAQ, core 172 | Removed the instruction to discuss significant changes and the contribution-guide link, scores 0.489 and 0.457. Unwarranted: these directly explain how to contribute patches, the subject of the heading and core. |
| Removed all | QA paper `1910.12477`, core 24 | Removed the method's F1 result of 70.45%, score 0.448. Unwarranted: a result is relevant to the method even if the method's description does not need the result to be understood. |
| Removed all | Same QA paper, core 25 | Kept the result as the core but removed the title and method description, scores 0.408–0.448. Unwarranted: the resulting passage loses what the result is about. |
| Removed some | Vue FAQ, core 25 | Kept the component-isolation bullet (0.623), removed the Composition API explanation (0.406) and tooling explanation (0.446). Both removed bullets support the core's claim that Vue handles large applications; one supplies a required answer component. |
| Removed some | Pandoc FAQ, core 24 | The protected core is just “Or”. The selector removed the one-inch-margin command (0.342), while keeping a different example (1.686). This anchor is too weak to support independent pruning decisions. |
| Removed some | Happy Hunter story, core 52 | Removed the description of Tai's pale face and nearly closed eyes (0.467). Those details are the question's annotated evidence for what made Tai look ill. The hook-in-throat cause remains elsewhere, so this is specifically a loss of the appearance evidence, not a claim that every illness question becomes unanswerable. |
| Kept filler, removed substance | Welsh education transcript, core 73 | Kept a greeting (1.852), while removing the explanation that GCSE resits take priority over the Welsh bac (0.438). For retrieval, I would retain the substantive explanation ahead of the greeting. |

The transcript core 79 is another weak anchor: it merely refers to an established track record. Its preview contains the substantive discussion of university admissions. Pruning removed a qualification about variable admissions decisions (0.340). Some relevant evidence remains, but the passage no longer contains the complete annotated answer. This benchmark measures complete cited evidence, not an independently generated answer's adequacy.

### Every drop-all case

My judgment is to restore at least some context in nine of these eleven cases. These are qualitative judgments, not newly assigned benchmark labels.

| Source / core | Input WordPieces | Judgment |
|---|---:|---|
| Tax benefits / 8 | 30 | Removing the generic lead-in is defensible. |
| `2001.07786` / 42 | 67 | Restore the explanation of the named team's context-selection method. |
| `2001.07786` / 43 | 67 | Restore the team identity needed by the core's pronoun. |
| Go / 172 | 93 | Restore contribution procedure and guide. |
| Go / 173 | 93 | Restore the question heading and repository context. |
| `1805.07882` / 40 | 60 | Restore the explanation of the dataset's unusual vocabulary size. |
| `1805.07882` / 41 | 60 | Restore the dataset-comparison context for the explanation. |
| `1910.12477` / 24 | 91 | Restore the method's evaluation result. |
| `1910.12477` / 25 | 91 | Restore the method being evaluated. |
| `1610.00479` / 76 | 94 | Removing a bare figure pointer is defensible in this text-only passage. |
| `1610.00479` / 77 | 94 | Restore the substantive explanation; pruning otherwise leaves a bare figure pointer as the core. |

## Tracing the problematic relationships

The directions below refer to the core/context pair selected by the current symmetric maximum. Values are attention densities.

| Relationship | Core reads context | Context reads core | Current mean / decision |
|---|---:|---:|---|
| Go repository location ↔ contribution discussion | 0.401 | 0.577 | 0.489 / remove |
| Tai's core ↔ description of his appearance | 0.320 | 0.614 | 0.467 / remove |
| Vue scaling claim ↔ Composition API bullet | 0.381 | 0.432 | 0.406 / remove |
| Pandoc “Or” ↔ one-inch command | 0.387 | 0.298 | 0.342 / remove |

Keeping a unit when either direction is strong would change the first two decisions at the current numeric cutoff. It would not fix the latter two. Such a change also changes the score distribution and would need its own development calibration; it is not a validated retrieval improvement.

In the 35-preview diagnostic sample, 43 of the 87 removed units had at least one directed score of 0.5 or higher. That establishes that averaging directions changes decisions. It does not establish that all 43 should be restored.

Layer averaging also hides variation. The connection between the named team and its tf-idf method in `2001.07786` scores approximately `0.714, 0.162, 0.267, 0.376, 0.406, 1.015` in layers 1–6; their average is 0.490 and it is removed. In that example, 43% of context-token attention in layer 2 goes to `[CLS]`, while the corresponding core-token average is 51%. We omit special tokens from the scored pairs, but their probability mass remains in the softmax denominator. The length multiplier does not compensate for this.

These observations explain the arithmetic of rejection. They do not prove that a particular head represents semantic relevance or that removing special-token mass would improve retrieval. Research on BERT similarly finds local-position, delimiter and linguistic patterns across heads. [Clark et al., 2019](https://aclanthology.org/W19-4828/)

## Controlled position and length probe

We reused the twelve frozen antecedent/definition/exception pairs, without changing their texts. Neutral whole sentences fill windows up to 128, 256 and 512 WordPieces. For each length and candidate, an adjacent and a separated arrangement contain exactly the same text units and total token count, preserve core/candidate order, and keep the core at the same token position. The candidate moves across the neutral padding. Here only the actual core sentence is the scoring anchor.

| Target length | Placement | Mean relevant score | Mean distractor score | Relevant kept / 12 | Distractors kept / 12 |
|---|---|---:|---:|---:|---:|
| 128 | Adjacent | 0.904 | 0.843 | 12 | 12 |
| 128 | Separated | 0.637 | 0.556 | 9 | 6 |
| 256 | Adjacent | 1.474 | 1.405 | 12 | 12 |
| 256 | Separated | 0.842 | 0.728 | 12 | 12 |
| 512 | Adjacent | 2.848 | 2.567 | 12 | 12 |
| 512 | Separated | 0.706 | 0.583 | 10 | 7 |

At each of the three lengths, the adjacent distractor outranks the separated relevant sentence in **all twelve pairs**. At the 512 target, a nearby bus/train sentence scores 2.615 against a compound-interest core, while the farther compound-interest definition scores 0.814. All adjacent distractors survive at threshold 0.5.

These are relation-test distractors: some share a topic but lack the particular antecedent, definition or exception being tested. Their keep counts are not an estimate of general irrelevant-sentence precision. The loan-versus-transport example is a clearer case of unrelated content receiving the larger score.

There is some relation signal: at the 512 target, relevant candidates beat their distractors at the same separated position in 12/12 pairs. But the current absolute score confounds that signal with placement and input length. Using the last layer alone still puts the adjacent distractor above the separated relevant candidate in 11/12 pairs; changing layers alone is unlikely to resolve the main calibration problem.

The earlier 18/24 longer-fixture result measured pairwise ordering, not threshold behavior. All 24 relevant and all 24 distractor inputs in that diagnostic exceed 0.5. It therefore did not validate the operating point used for pruning.

This probe is diagnostic evidence about this scorer, not a new estimate of retrieval quality. Reordering neutral padding is a controlled input perturbation; it does not explain every natural-language failure.

## Q, K and V

For one attention head, the essential operations are:

```text
A = softmax(Q K^T / sqrt(d))
O = A V
```

Q and K already determine the probabilities used by our scorer. The encoder uses V internally, including when constructing hidden states used by later layers. Our pruning statistic directly reads only A. The current ONNX outputs expose the final hidden states and six attention matrices; they do not expose per-layer Q, K or V. [Transformer definition](https://arxiv.org/abs/1706.03762)

A value-aware alternative could measure the magnitude of a candidate's contribution through AV and the attention output projection, in both directions. This accounts for the content and magnitude carried by values, rather than only the routing coefficients. Research supports considering transformed-value norms when interpreting attention. [Kobayashi et al., 2020](https://aclanthology.org/2020.emnlp-main.574/)

That is a plausible experiment, not an established fix here. Projected values, cancellation across tokens/heads, residual connections and later layers matter; raw V similarity or norm alone is insufficient. A large contribution can still be irrelevant to a future retrieval question. Exposing V requires an instrumented ONNX export, though the values are already computed during inference. No value-aware score was evaluated in this investigation.

## Recommended next experiment

Keep the unpruned preview as the current reference. Before building refill or directional windows:

1. **Protect weak anchors and dependent structures.** Fall back to the full preview for context-free fragments such as “Or” or a bare figure pointer. Treat introductions, code examples and explanations as linked structures where needed. Compare this simple guard independently, rather than attributing its effect to attention.
2. **Calibrate relatedness, keeping one global threshold.** Use development-only positive/negative sentence relations matched for distance, input length and unit length. Compare the current directional mean with a stronger-direction rule, and calibrate away the distance/length baseline. Evaluate actual keep/drop behavior, including exceptions and results. Do not impose a retention quota. A threshold on a calibrated score can still keep all or none.
3. **Test projected-value contributions against the calibrated attention-only control.** Hold anchors, text units, window size and returned passages fixed, so any improvement can be attributed to the extra value information. Retune only on development; these inspected validation examples are now diagnostic material and cannot provide independent confirmation.

Prefer a simpler selector if it performs similarly. Do not infer that an engineering change that repairs these examples necessarily improves retrieval overall. If a small, calibrated attention/value comparison does not earn its cost, a model trained to judge sentence relationships is a more principled alternative than adding more raw-attention heuristics.

## Artifacts and checks

- [35-preview traces](2026-12-02-preview-attention-inspection.json): original/retained text, per-unit scores, both directions, all layer/head scores, strongest token links, special-token mass, model output contract, and code/source hashes.
- [144-forward controlled probe](2026-12-02-attention-geometry-probe.json): every input identity, score and summary; frozen input windows are stored with the original run under `geometry-probe-inputs.json`.
- Recomputed all 288 cached context scores; original text/citations and retained text match the frozen run. Verified equal input lengths and unchanged core positions in each controlled placement comparison.
- 179 diagnostic model calls, approximately 11.34 seconds inside the model, and zero new embedding calls. Source reconstruction and analysis add wall time.
- The original retrieval report and measured runtime remain unchanged. These diagnostics have not been committed as a successful retrieval experiment.

```powershell
node benchmarks/inspect-preview-attention.mjs
node benchmarks/probe-attention-geometry.mjs
```
