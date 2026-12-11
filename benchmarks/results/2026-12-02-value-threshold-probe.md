# Larger value-contribution thresholds

Development score distribution has median 3.46 for the mean vector contribution, versus .83 for raw attention. Initial thresholds .25 through 1.5 mainly test light pruning.

This separate screen extends the initial threshold range on development only. It reuses the exact cached features and keeps a global threshold. No per-preview quota is imposed.

| Weights / cutoff | Dense first | Dense five | Context tokens retained |
|---|---:|---:|---:|
| unpruned | 45.48% | 70.95% | 100.00% |
| current | 44.98% | 72.04% | 85.02% |
| [0.5, 0.5, 0] / 1.5 | 44.67% | 72.09% | 92.62% |
| [0.5, 0.5, 0] / 2 | 44.04% | 70.23% | 82.96% |
| [0.5, 0.5, 0] / 4 | 46.49% | 69.47% | 31.44% |
| [0.5, 0.5, 0] / 8 | 45.41% | 69.58% | 5.76% |
| [0, 0, 1] / 1.5 | 44.80% | 70.31% | 95.97% |
| [0, 0, 1] / 2 | 44.70% | 68.49% | 92.08% |
| [0, 0, 1] / 4 | 44.09% | 68.28% | 62.57% |
| [0, 0, 1] / 8 | 47.01% | 69.53% | 17.53% |

Selected development candidate: `vector-0-1.5`. Advance to reused validation: **False**.
Development dense complete@5, then complete@1 within .15pp, then lower threshold and symmetric mean. Validate only if a cutoff above 1.5 beats unpruned and the best 1.5 control by more than .15pp complete@5, with <=.5pp first-hit loss. Otherwise stop this screen.

The screen adds eight vector settings (including two 1.5-cutoff controls); six are higher-cutoff additions to the main grid. All settings were declared before their retrieval outcomes were inspected.

[Machine-readable results](2026-12-02-value-threshold-probe.json) contain provenance, all development scores, retained volume and embedding costs.
