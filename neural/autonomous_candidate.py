"""Bounded full-model candidate training, using the existing fleet gradient adapter.
Never changes deployed weights. Heldout gates are evaluated only after selection.
No scheduler, remote GPU or human-data qualification is claimed.
"""
import argparse
import base64
import copy
import hashlib
import json
import math
import subprocess
from pathlib import Path
import numpy as np
from fleet_worker import ORDER, data, forward, load, numpy_grad

ROOT = Path(__file__).resolve().parents[1]
ACCEPTED = ROOT / "src/lib/neural/weights.ts"
RATES = (0.005, 0.025)
TRAIN_SEED, VALID_SEED = 20261281, 20261282
GATE_SEEDS = (20261203, 20261283)
TRAIN_ROWS, VALID_ROWS, GATE_ROWS, ROUNDS, BATCH = 768, 384, 1024, 3, 64


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def evaluate(p, d):
    nav = joint = all_intents = tokens = token_correct = 0
    loss = 0.
    for i in range(0, len(d[0]), BATCH):
        b = tuple(v[i:i+BATCH] for v in d)
        _, _, action, _, _, tok = forward(p, b[0], b[2])
        valid = b[3] >= 0
        mask = b[4] > 0
        pred = action.reshape(-1, 4, 3).argmax(-1)
        match = pred[mask] == b[1][mask]
        nav += int(mask.sum())
        joint += int(match[:, :3].all(1).sum())
        all_intents += int(match.all(1).sum())
        tokens += int(valid.sum())
        token_correct += int((tok.argmax(-1)[valid] == b[3][valid]).sum())
        loss += numpy_grad(p, b)[0]
    if not nav or not tokens or not math.isfinite(loss):
        raise ValueError("invalid evaluation")
    return {"rows": len(d[0]), "navigation": nav, "joint": joint / nav,
            "allIntents": all_intents / nav, "tokens": tokens,
            "tokenAccuracy": token_correct / tokens, "meanLoss": loss / len(d[0])}


def gate(base, candidate):
    """No regressions in the measured quality axes; meaningful joint gain."""
    keys = ("joint", "allIntents", "tokenAccuracy", "meanLoss")
    if any(not math.isfinite(x[k]) for x in (base, candidate) for k in keys):
        return False
    return (candidate["joint"] >= base["joint"] + .005
            and candidate["allIntents"] >= base["allIntents"]
            and candidate["tokenAccuracy"] >= base["tokenAccuracy"]
            and candidate["meanLoss"] <= base["meanLoss"])


def quantize(artifact, p):
    a = copy.deepcopy(artifact)
    serving = {}
    for name, kind in ORDER:
        key = name + "." + kind
        v = p[key]
        if not np.isfinite(v).all():
            raise ValueError("nonfinite parameters")
        layer = a["layers"][name]
        if kind == "weight":
            scale = float(np.max(np.abs(v)) / 127) or 1.
            q = np.round(v / scale).clip(-127, 127).astype(np.int8)
            layer["weight"] = base64.b64encode(q.tobytes()).decode()
            layer["scale"] = scale
            serving[key] = q.astype(np.float32) * np.float32(scale)
        else:
            layer["bias"] = v.tolist()
            serving[key] = v.copy()
    a["version"] = "warpfield-neural-v2-bounded-candidate"
    raw = ("export const weights = " + json.dumps(a, separators=(",", ":"), ensure_ascii=False) + ";\n").encode()
    return raw, serving


def train(p0, d, lr):
    p = {k:v.copy() for k,v in p0.items()}
    for round_index in range(ROUNDS):
        rng = np.random.default_rng(TRAIN_SEED + round_index)
        order = rng.permutation(len(d[0]))
        for i in range(0, len(order), BATCH):
            ids = order[i:i+BATCH]
            b = tuple(v[ids] for v in d)
            _, g = numpy_grad(p, b)
            if not np.isfinite(g).all():
                raise ValueError("nonfinite gradient")
            at = 0
            for name, kind in ORDER:
                key = name + "." + kind
                n = p[key].size
                p[key] -= np.float32(lr / len(ids)) * g[at:at+n].reshape(p[key].shape)
                at += n
            if at != g.size:
                raise ValueError("gradient dimension mismatch")
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="new candidate-only directory")
    args = ap.parse_args()
    out = Path(args.out).resolve()
    if out == ROOT or ROOT in out.parents:
        raise ValueError("candidate output must be outside source checkout")
    out.mkdir(parents=True, exist_ok=False)
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    committed = subprocess.check_output(["git", "show", "HEAD:src/lib/neural/weights.ts"], cwd=ROOT)
    artifact, p0, weights_hash = load(ACCEPTED)
    if sha(committed) != weights_hash:
        raise ValueError("serving weights differ from pinned source")
    train_data, train_hash = data(TRAIN_ROWS, TRAIN_SEED, "train")
    val_data, val_hash = data(VALID_ROWS, VALID_SEED, "train")
    baseline_val = evaluate(p0, val_data)
    arms = []
    for lr in RATES:
        p = train(p0, train_data, lr)
        raw, serving = quantize(artifact, p)
        metrics = evaluate(serving, val_data)
        changed = sum(int(np.count_nonzero(p[k] != p0[k])) for k in p)
        arms.append((lr, raw, serving, metrics, changed))
        print(json.dumps({"rate":lr,"validation":metrics,"changed":changed}), flush=True)
    selected = min(arms, key=lambda a: (a[3]["meanLoss"], -a[3]["joint"], a[0]))
    lr, raw, serving, validation, changed = selected
    candidate_path = out / "candidate.ts"
    candidate_path.write_bytes(raw)
    # Evaluate the actual serialized serving artifact, not unquantized parameters.
    _, restored, candidate_hash = load(candidate_path)
    for k in serving:
        if not np.array_equal(restored[k], serving[k]):
            raise ValueError("candidate serialization parity")
    gates = []
    for seed in GATE_SEEDS:
        held, digest = data(GATE_ROWS, seed, "test")
        base, cand = evaluate(p0, held), evaluate(restored, held)
        passed = gate(base, cand)
        gates.append({"seed":seed, "datasetSha256":digest, "baseline":base, "candidate":cand, "passed":passed})
        print(json.dumps(gates[-1]), flush=True)
    if sha(ACCEPTED.read_bytes()) != weights_hash:
        raise ValueError("serving weights mutated")
    receipt = {"schema":"warpfield.autonomous-candidate/v1","sourceSha":source,
               "weightsSha256":weights_hash,"candidateSha256":candidate_hash,
               "numpy":np.__version__,"backend":"existing fleet NumPy full-model gradient",
               "train":{"seed":TRAIN_SEED,"rows":TRAIN_ROWS,"rounds":ROUNDS,"datasetSha256":train_hash},
               "validation":{"seed":VALID_SEED,"rows":VALID_ROWS,"datasetSha256":val_hash,"baseline":baseline_val},
               "arms":[{"rate":a[0],"validation":a[3],"parametersChanged":a[4]} for a in arms],
               "selectedRate":lr,"selectedParametersChanged":changed,"parameterCount":sum(v.size for v in p0.values()),
               "heldout":gates,"eligibleForProductReview":all(g["passed"] for g in gates),
               "promoted":False,"qualification":"Synthetic source-owned lexical families, separate seeds; heldout families not used in candidate training or selection. Existing incumbent retained. Product/browser review required even if eligible."}
    (out / "receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
    print(json.dumps(receipt,indent=2),flush=True)


if __name__ == "__main__":
    main()
