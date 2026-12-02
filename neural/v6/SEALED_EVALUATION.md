# Independent-language qualification

The human acceptance campaign is intentionally not fabricated. An independent
custodian must collect original utterances from at least six test writers
who have not seen the training lexicon, across at least four languages.
Use target trajectory illustrations without giving writers vocabulary.
Calibration needs at least 300 executable and 300 must-abstain rows; the
sealed test needs 600 executable and 300 must-abstain rows. Calibration and
test authors and exact prompts must be disjoint. Assign pseudonymous
writer IDs, do not collect personal details. Record task-specific consent
and provenance outside the model repository. Do not send customer data.

Each JSON manifest has schema `warpfield.v6.sealed-set.v1`, provenance
`independent-human` (custodian attestation), and rows with id, writer
(`writer-...`), language, kind (nav/mission), typed prompt (same input
framing as V5), expectation (execute/abstain), and independently annotated
actions for executable rows. Optional oracleAtoms are independently
annotated text/class-id pairs to isolate grammar error. Must-abstain rows
must not carry executable actions. The script refuses wrong hash,
overlapping writers/prompts or insufficient counts. Four languages are
required for qualification even though the current model supports only
EN/FI/SV; unsupported inputs are not counted as successful executions.

Freeze the model and both exact file SHA256s before evaluation. Limit
access to the test set to the independent evaluator; use the existing
Nexus/Work receipt ledger to record the evaluation count. The local
script does not enforce a cross-host global evaluation budget.

```sh
node --experimental-strip-types neural/v6/eval_intent.mjs sealed src/lib/authority/warp_core.wasm src/lib/neural/v6-random.bin calibration.json CAL_SHA test.json TEST_SHA
```

The evaluator calibrates a selective threshold on calibration only; if
zero wrongful clearances and >=60% coverage are impossible it fails
without evaluating the sealed test. For accepted rows it executes the
exact confirmed plan on an isolated Rust/WASM authority and compares
final position, velocity, attitude, boost and mood to an independently
annotated reference plan within stated tolerances. It reports potential
wrong motion if confirmed, not a claim that a real human confirmed it.
The product preview always requires explicit approval until independent
qualification; no automatic promotion. Synthetic development evaluation
uses an explicitly distinct mode and cannot satisfy the human gate.
