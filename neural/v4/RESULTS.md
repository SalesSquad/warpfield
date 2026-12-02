# Architecture comparison — actual execution 1 Dec 2026

Existing shared 16-vCPU UpCloud worker; bounded CPU runs alongside V3 training. Original V3 source fea3f0ee28a56461cf0188694fc7863363b57fec, V4 comparison source 415b78b15e51776dbd3557d2e7c0941ecce9fc37, validation selection source ea2f650a67eb741127823b2b935d11ee791e74cb. Same 256 synthetic rows (fixture SHA-256 6c0cfb7542fc023f2e8425e49d9eab8b74a1997c14afa722bb744533bb80cb8e; 163 nav, 36 mission, 57 log). V3 checkpoints have different training steps/compute; do not claim matched-compute scale comparison. V4 has an explicit handcrafted input grammar and copied chart counts; this is a system comparison, not a pure learned-model comparison.

| Arm | Exact nav plan | Exact two-leg mission | Abstention recall |
|---|---:|---:|---:|
| V3 31.76M step 1500 | 25.77% | 0% | 50% |
| V3 4.87M step 2000 | 37.42% | 5.56% | 69.05% |
| V4 char nearest | 71.17% | 19.44% | 100% |
| V4 own MLP 413,973 | 69.94% | 11.11% | 100% |
| V4 frozen E5 nearest | 84.05% | 38.89% | 100% |
| V4 E5 linear | 82.21% | 72.22% | 100% |
| V4 semantic + char MLP 487,701 | 74.85% | 44.44% | 100% |
| V4.1 validation-selected mixture | 77.91% | 50% | 100% |

Frozen multilingual-e5-small revision 614241f622f53c4eeff9890bdc4f31cfecc418b3, loaded locally offline. No external inference requests. The V4.1 mix (75% E5 linear, 25% own MLP) was selected on 512 synthetic validation rows with one AX phrase held out per class/language; it underperformed the simpler E5 linear head on development and authored challenge. In the 57-row agent-authored challenge (42 nav, 6 missions, 9 copied logs), E5 linear achieved 29/42 nav and 3/6 mission, 9/9 requested abstentions; own MLP 24/42 nav and 3/6 mission, 8/9 abstentions. Small non-blind test: no safety guarantee. Neither the deeper learned head nor validated mixture beats the best conventional frozen-feature comparator. No claim of optimality or unrestricted natural-language competence.

The trained heads and frozen E5 prototype features are stored in the existing private S3 prefix (3,362,519 bytes, exact SHA256 d8c75fdaa9bfbb16dc069ff2f180fda09565d74c0dcd58be171aa997aebf9536; byte readback passed). See heads-storage.json. Existing V3 lanes were not stopped or altered. No product promotion, runtime E5 dependency or live scheduler changes.

Decision: use typed task decomposition and separate language understanding from execution; prioritize diverse multilingual data, pretrained-to-owned distillation and independent composed-task tests over blind scaling. Retain the best classical baseline. A spatial policy must beat the tuned geometric/MPC comparator on actual Rust trajectories, not merely reproduce it. No proof of global optimum. Evaluate models on task accuracy, wrong-action risk, latency, memory, energy, model size and transfer; publish the Pareto frontier, not a single parameter-count target.
