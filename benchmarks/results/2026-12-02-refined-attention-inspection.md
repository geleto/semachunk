# Inspecting refined attention decisions

Diagnostic examples selected and inspected before this study. Counts are not relevance accuracy. Direction counts use the core pair that won under the old symmetric score. Family nominees and thresholds are frozen on development; the three explicitly labeled .5 directional variants are diagnostic only. No setting is selected from these examples or fixtures.

Directions are core queries reading context (forward), and context queries reading core (reverse). Both directions come from the same forward pass.

## Original removed units

| Position | Both below .5 | Reverse only reaches .5 | Forward only reaches .5 |
|---|---:|---:|---:|
| all | 44 | 28 | 15 |
| before | 26 | 11 | 13 |
| after | 18 | 17 | 2 |

## Changes on the 35 inspected previews

| Recipe | Previously removed units restored / 87 | Previously kept units removed / 201 | Guarded previews |
|---|---:|---:|---:|
| current | 0 | 0 | 0 |
| Frozen nominee (best) | 61 | 0 | 0 |
| direction (r016) | 70 | 2 | 0 |
| geometry (r128) | 54 | 0 | 0 |
| current-structure | 28 | 0 | 8 |
| layers (r065) | 61 | 0 | 0 |
| renorm (r077) | 50 | 0 | 0 |
| vnorm (r101) | 68 | 6 | 0 |
| vshare (r105) | 50 | 0 | 0 |
| vvector (r118) | 47 | 17 | 0 |
| forward-at-.5 | 16 | 34 | 0 |
| diagnostic (reverse-at-.5) | 29 | 9 | 0 |
| maximum-at-.5 | 43 | 0 | 0 |

Restoration is descriptive: some original removals were sensible. Guard restoration is separate from the scoring effect. Retrieval outcomes, not these counts, decide whether the change is useful.

## Specific decisions

| Example | Old score | Frozen score | Frozen decision |
|---|---:|---:|---|
| Go contribution procedure | 0.489 | 0.673 | keep |
| Vue Composition API explanation | 0.406 | 0.529 | keep |
| Tai appearance evidence | 0.467 | 0.619 | keep |
| QA method evaluation result | 0.448 | 0.720 | keep |
| GCSE resit explanation | 0.438 | 0.760 | keep |
| Greeting | 1.852 | 2.115 | keep |
| Pandoc one-inch-margin command | 0.342 | 0.378 | remove |

The new score restores substantive material in several earlier failures, but also retains the greeting. The Pandoc command still fails under the fragment “Or”; the weak-anchor guard restores it. Repairing selected examples does not establish corpus-wide retrieval improvement.

## Former drop-all previews under the frozen nominee

| Source / core | Core tokens | Retained context units / total | Guard applied |
|---|---:|---:|---|
| Tax Benefits for Higher Education \| Federal Student Aid#1_0 / 8 | 21 | 1 / 1 | false |
| 2001.07786 / 42 | 19 | 2 / 2 | false |
| 2001.07786 / 43 | 41 | 2 / 2 | false |
| go / 172 | 45 | 2 / 2 | false |
| go / 173 | 35 | 2 / 2 | false |
| 1805.07882 / 40 | 30 | 1 / 1 | false |
| 1805.07882 / 41 | 25 | 1 / 3 | false |
| 1910.12477 / 24 | 70 | 1 / 1 | false |
| 1910.12477 / 25 | 14 | 3 / 3 | false |
| 1610.00479 / 76 | 82 | 1 / 1 | false |
| 1610.00479 / 77 | 6 | 2 / 3 | false |

## Controlled position probe with a 512-position ceiling

| Recipe | Adjacent relevant / distractors kept | Separated relevant / distractors kept | Near distractor beats far relevant |
|---|---:|---:|---:|
| current | 12 / 12 | 10 / 7 | 12 / 12 |
| Frozen nominee (best) | 12 / 12 | 12 / 12 | 12 / 12 |
| direction (r016) | 12 / 12 | 12 / 12 | 12 / 12 |
| geometry (r128) | 12 / 12 | 11 / 11 | 12 / 12 |
| current-structure | 12 / 12 | 11 / 9 | 12 / 12 |
| layers (r065) | 12 / 12 | 12 / 12 | 12 / 12 |
| renorm (r077) | 12 / 12 | 11 / 11 | 12 / 12 |
| vnorm (r101) | 12 / 12 | 12 / 12 | 10 / 12 |
| vshare (r105) | 12 / 12 | 12 / 12 | 12 / 12 |
| vvector (r118) | 12 / 12 | 12 / 12 | 10 / 12 |
| forward-at-.5 | 12 / 12 | 7 / 6 | 12 / 12 |
| diagnostic (reverse-at-.5) | 12 / 12 | 11 / 11 | 12 / 12 |
| maximum-at-.5 | 12 / 12 | 11 / 11 | 12 / 12 |

Each count is out of twelve relation fixtures. Distractors lack the targeted relation; some remain topically related. These are not corpus relevance labels. Placement comparisons preserve core position, total length and text units. Raw score ordering is shown even when a guard overrides the keep/drop decision.

This additional probe used 144 model forwards, 31.69 seconds inside the model, and no embedding calls. Original scores reproduced within 8.88e-16.

[Full traces](2026-12-02-refined-attention-inspection.json) include both directions, every changed sentence, all frozen recipe decisions and fixtures at 128/256/512. [Retrieval study](2026-12-02-attention-refine.md) reports the actual benchmark.
