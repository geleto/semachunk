# Directional and value-aware preview pruning

No supported improvement from the frozen nominee; retain the unpruned preview.

Development evaluated 178 configurations, then compared guards on the selected scorer. The final frozen nominee is **best**; the strongest cheap comparator is **current**. Validation contains 2,126 previously used questions. Failure examples also informed the design, so this is not independent confirmation.

The original core and boundaries remain intact. Every arm embeds and returns the same retained text. Decisions use a global numeric threshold; all/some/none may survive without a retention quota. Proximity corrections compete with the unchanged learned proximity signal.

## Frozen settings

```json
{
  "family": "layers",
  "feature": "raw",
  "pool": "last3",
  "weights": [
    0,
    0,
    1
  ],
  "threshold": 0.5,
  "method": "feature",
  "cost": 1.1
}
```

## Retrieval

| Arm | Dense first | Dense five | Default first | Default five |
|---|---:|---:|---:|---:|
| unpruned | 59.32% | 87.84% | 62.11% | 91.09% |
| current | 58.61% | 87.33% | 61.38% | 89.73% |
| best | 59.01% | 87.48% | 62.16% | 90.15% |
| r016 | 60.12% | 87.66% | 62.91% | 90.94% |
| r128 | 60.23% | 87.65% | 62.26% | 90.14% |
| current-structure | 58.93% | 87.81% | 61.55% | 90.04% |
| r065 | 59.01% | 87.48% | 62.16% | 90.15% |
| r077 | 59.04% | 87.36% | 61.96% | 90.00% |
| r101 | 58.90% | 87.50% | 61.84% | 89.96% |
| r105 | 59.19% | 87.36% | 62.11% | 90.00% |
| r118 | 58.56% | 86.81% | 61.52% | 89.64% |
| cosine-rate | 57.83% | 87.02% | 62.26% | 90.27% |
| random-mean | 58.56% | 87.55% | 61.75% | 90.64% |

## Family nominees

| Family | Arm | Feature / layers | Direction weights | Threshold | Guard |
|---|---|---|---|---:|---|
| direction | r016 | raw/all | [0, 1, 0] | 0.35 | none |
| geometry | r128 | raw/all | [0, 0, 1] | 0.35 | none |
| guard | current-structure | current/all | [0.5, 0.5, 0] | 0.5 | structure |
| layers | r065 | raw/last3 | [0, 0, 1] | 0.5 | none |
| renorm | r077 | renorm/all | [0.5, 0.5, 0] | 0.5 | none |
| vnorm | r101 | vnorm/last1 | [0, 0, 1] | 0.75 | none |
| vshare | r105 | vshare/all | [0.5, 0.5, 0] | 0.5 | none |
| vvector | r118 | vvector/last1 | [0.5, 0.5, 0] | 1.5 | none |

The weights are `[core→context, context→core, max(both)]`. `renorm` removes non-content attention mass from the row denominator. `vnorm` weights attention by projected-value magnitude; `vshare` also renormalizes those weighted rows. `vvector` measures the projected vector contribution after cancellation within units and across heads.

## Direction weights on development

| Weights | Selected threshold | Dense first | Dense five |
|---|---:|---:|---:|
| [0, 0, 1] | 0.5 | 46.18% | 72.09% |
| [0, 0.25, 0.75] | 0.5 | 44.44% | 72.09% |
| [0, 0.5, 0.5] | 0.5 | 44.98% | 72.09% |
| [0, 0.75, 0.25] | 0.35 | 45.37% | 72.74% |
| [0, 1, 0] | 0.35 | 45.37% | 72.74% |
| [0.25, 0, 0.75] | 0.35 | 45.42% | 70.95% |
| [0.25, 0.25, 0.5] | 0.75 | 46.45% | 70.82% |
| [0.25, 0.5, 0.25] | 0.5 | 44.95% | 72.04% |
| [0.25, 0.75, 0] | 0.35 | 45.37% | 72.74% |
| [0.5, 0, 0.5] | 0.35 | 45.45% | 72.74% |
| [0.5, 0.25, 0.25] | 0.35 | 45.42% | 72.74% |
| [0.5, 0.5, 0] | 0.35 | 45.40% | 72.74% |
| [0.75, 0, 0.25] | 0.75 | 46.96% | 71.23% |
| [0.75, 0.25, 0] | 0.5 | 46.18% | 70.93% |
| [1, 0, 0] | 0.35 | 45.42% | 72.71% |

Each row chooses its threshold using the same development rule. Only the single family nominee proceeds as the directional comparison on validation; this table does not select a new winner.

## Frozen nominee changes

| Index / mode / comparator | First change [95% CI] | Five change [95% CI] |
|---|---:|---:|
| windows/dense/unpruned | -0.31pp [-0.80, 0.09] | -0.36pp [-0.80, -0.02] |
| windows/dense/current | 0.40pp [-0.91, 1.80] | 0.15pp [-0.37, 0.71] |
| windows/dense/cosine-rate | 1.18pp [-0.24, 2.54] | 0.45pp [-0.10, 1.17] |
| windows/dense/random-mean | 0.45pp [-0.34, 1.37] | -0.07pp [-0.50, 0.31] |
| windows/default/unpruned | 0.05pp [-0.07, 0.22] | -0.94pp [-2.41, 0.01] |
| windows/default/current | 0.78pp [-0.51, 2.13] | 0.42pp [0.02, 0.94] |
| windows/default/cosine-rate | -0.10pp [-3.34, 2.74] | -0.12pp [-1.63, 1.13] |
| windows/default/random-mean | 0.41pp [-0.26, 1.22] | -0.49pp [-1.62, 0.32] |
| combined/dense/unpruned | 0.00pp [0.00, 0.00] | -0.15pp [-0.48, 0.00] |
| combined/dense/current | -0.17pp [-0.52, 0.00] | 0.00pp [0.00, 0.00] |
| combined/dense/cosine-rate | 0.32pp [-0.01, 0.62] | 0.18pp [-0.29, 0.57] |
| combined/dense/random-mean | 0.10pp [0.00, 0.24] | -0.08pp [-0.41, 0.19] |
| combined/default/unpruned | -0.03pp [-0.06, 0.00] | -0.14pp [-0.49, 0.03] |
| combined/default/current | -0.09pp [-0.27, 0.00] | -0.01pp [-0.03, 0.00] |
| combined/default/cosine-rate | 0.30pp [-0.05, 0.59] | 0.19pp [-0.29, 0.57] |
| combined/default/random-mean | 0.10pp [-0.00, 0.25] | -0.08pp [-0.38, 0.17] |

Intervals use 2,000 paired source-cluster bootstrap replicates within equally weighted domains. Family comparisons are secondary, unadjusted comparisons; none replaces the preselected winner.

## Retention and cost

Eligible validation previews: 1,021. The nominee retained 94.72% of removable context tokens; 877 previews kept all, 144 kept some and 0 kept none. Guarded previews count as all-kept. Native selector overflow stays unchanged in every arm.
The nominee guard preserved 0 eligible previews. The control-defined exposure subset contains 1,227 questions; descriptive metrics are included in the JSON.
Aggregate volume check: True; cosine-rate retained 94.72%, random mean 94.68%. These controls match amount without per-preview quotas or query labels.

Embedding usage: 6,580 inputs / 2,591,791 tokens / 34 requests. Feature extraction: 1,187 forwards, 247.2s inside the model, 1131.1s total, peak observed process RSS 1654 MiB.

## Verification and limits

- The instrumented ONNX graph preserves weights/operators. Original outputs and AV output-projection reconstruction were checked at 8, 128 and 512 positions.
- Every eligible cached original attention score agrees within 1e-5, with identical threshold-.5 decisions. Unpruned and current ordered hits, text, citations and scores reproduce the frozen prior benchmark.
- Projected value magnitudes and vector contributions measure model influence, not ground-truth semantic relevance. Residuals and subsequent nonlinear layers are not causal-attribution targets here.
- Length/distance corrections are explicit experimental formulas, not learned probabilities. The uncorrected attention families retain learned positional preferences.
- Preserving extra context via a guard is a separate effect from better scoring. All family settings and development scores are retained in the machine-readable report.
- Development has 9 weak-anchor previews and 0 structured previews among 166 eligible anchors. A guard with no development coverage cannot be selected on evidence from validation.
- Production defaults are unchanged. Independent validation is still needed before adoption.
- [Full results](2026-12-02-attention-refine.json) include source-domain metrics, family comparisons, all development configurations, evidence-loss diagnostics, costs and artifact hashes.

## Reproduction

```powershell
node --test benchmarks/attention-refine-checks.mjs
node benchmarks/attention-refine-run.mjs development grid
benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py select1 C:\Projects\semachunk\benchmarks\.cache\attention-refine\ef2face9110047c40995
node benchmarks/attention-refine-run.mjs development guards
benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py select2 C:\Projects\semachunk\benchmarks\.cache\attention-refine\ef2face9110047c40995
foreach ($fold in @('development','confirmation','fresh','holdout','replication')) {
    node benchmarks/attention-refine-run.mjs $fold final
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py report C:\Projects\semachunk\benchmarks\.cache\attention-refine\ef2face9110047c40995
```
