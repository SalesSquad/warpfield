# V4 architecture comparison

Hypothesis: explicit typed semantic edits and compositional execution can improve systematic command generalization over autoregressive byte-level generation. The original V3 language model has low exact-plan accuracy despite high teacher-forced token accuracy. Do not equate larger size with optimum.

This research implements a learned atomic classifier with explicit grammatical scope (corrections, negation, conflict, leg boundaries, prior state) and typed execution. The same grammar is used for strong character nearest-neighbor and linear baselines, an own-weight MLP, frozen multilingual E5 nearest/linear baselines, and a hybrid learned head. The E5 arm is a frozen pretrained comparison requiring E5 locally; it is not an own-only model. Chart counts are copied from serialized observations. The classifier is trained using V3 AX lexicon and train frames, not HOLD. V3 has a less restrictive input model, and grammar is handcrafted for the corpus; report comparison as a domain-specific pipeline comparison, not general model superiority. No promotion or runtime dependency change.

Run on admitted CPU with the existing V3 corpus, then evaluate the exact V3 checkpoint on the same seed and row count. The current HOLD corpus is development data, not a sealed independent human-language test. See actual receipts before making claims.

Prior art: Lake & Baroni, SCAN, ICML 2018, https://proceedings.mlr.press/v80/lake18a.html; multilingual E5 existing cached model, https://github.com/microsoft/unilm/tree/master/e5; Axiom GENESIS #103 negative result, https://github.com/SalesSquad/axiom-neural/pull/103. No third-party model weights imported into GitHub.
