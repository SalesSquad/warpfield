// Isolated event-prefix DAG for the pinned Rust/WASM resident
// authority. Never attach an existing live Timeline or perform live commands.
import { prepareVerifiedWasmSim } from "../../../vendor/omnigenesis/runtime/sim/wasm.js";
const MAX_BRANCHES = 128,
  MAX_EVENTS = 24,
  MAX_TICK = 36000,
  MAX_SAVE = 2 * 1024 * 1024;
const MAX_NODES = 1024,
  MAX_BYTES = 64 * 1024 * 1024;
const OWNER = Symbol("exclusive resident instance");
// Exact comparison, not a hash. Word lanes preserve all byte bits, and
// DataView supports arbitrary byte offsets. The final partial word is explicit.
export function equalStateBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const n = a.byteLength;
  if (a === b) return true;
  let i = 0;
  if (n >= 16) {
    const av = new DataView(a.buffer, a.byteOffset, n),
      bv = new DataView(b.buffer, b.byteOffset, n);
    for (; i + 4 <= n; i += 4) if (av.getUint32(i, true) !== bv.getUint32(i, true)) return false;
  }
  for (; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}
const eq = equalStateBytes;
const sameState = (a, b) =>
  a === b || Boolean(a && b && a.tick === b.tick && a.hash === b.hash && eq(a.bytes, b.bytes));
const sha = async (b) =>
  Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", b)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
const assert = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const bounded = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const exactKeys = (x, keys) => Object.keys(x).sort().join(",") === [...keys].sort().join(",");
function normalize(event) {
  assert(event && typeof event === "object" && !Array.isArray(event), "invalid event");
  if (event.kind === "ticks" && exactKeys(event, ["kind", "count"]) && bounded(event.count, 1, 120))
    return { kind: "ticks", count: event.count };
  if (
    event.kind === "call" &&
    exactKeys(event, ["kind", "agent", "x", "z"]) &&
    bounded(event.agent, 1, 1e6) &&
    [event.x, event.z].every(
      (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e6,
    )
  )
    return {
      kind: "call",
      agent: event.agent,
      x: Object.is(event.x, -0) ? 0 : event.x,
      z: Object.is(event.z, -0) ? 0 : event.z,
    };
  if (
    event.kind === "weather" &&
    exactKeys(event, ["kind", "weather"]) &&
    ["clear", "rain"].includes(event.weather)
  )
    return { kind: "weather", weather: event.weather };
  throw Error("unsupported event");
}
function checkpoint(sim) {
  const bytes = sim.save();
  assert(
    bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= MAX_SAVE,
    "invalid checkpoint size",
  );
  const tick = sim.tickCount(),
    hash = sim.hash();
  assert(bounded(tick, 0, MAX_TICK) && /^[0-9a-f]{16}$/.test(hash), "invalid checkpoint identity");
  // save() in our exclusively owned WASM adapter already returns a detached copy.
  return { bytes, tick, hash };
}
function restore(sim, state) {
  // The adapter copies the input into WASM memory synchronously.
  assert(sim.restore(state.bytes), "restore rejected");
  const observed = checkpoint(sim);
  assert(
    observed.tick === state.tick && observed.hash === state.hash && eq(observed.bytes, state.bytes),
    "restore parity",
  );
}
function validRoot(root) {
  assert(
    root &&
      root.bytes instanceof Uint8Array &&
      root.bytes.length > 0 &&
      root.bytes.length <= MAX_SAVE &&
      bounded(root.tick, 0, MAX_TICK) &&
      typeof root.hash === "string" &&
      /^[0-9a-f]{16}$/.test(root.hash),
    "invalid root",
  );
  return { bytes: root.bytes.slice(), tick: root.tick, hash: root.hash };
}
function validate(root, branches) {
  assert(
    Array.isArray(branches) && branches.length > 0 && branches.length <= MAX_BRANCHES,
    "branch budget",
  );
  return branches.map((b) => {
    assert(Array.isArray(b) && b.length > 0 && b.length <= MAX_EVENTS, "event budget");
    const e = b.map(normalize);
    assert(
      root.tick + e.reduce((n, x) => n + (x.kind === "ticks" ? x.count : 0), 0) <= MAX_TICK,
      "tick budget",
    );
    return e;
  });
}
function apply(sim, event, parent, work) {
  let result = null,
    refused = false,
    reason = null;
  // Source command() only queues JSON; a nonnegative code is NOT proof
  // that the actor exists or the action took effect. Reject unknown villagers.
  if (
    event.kind === "call" &&
    !sim.snapshot().agents.some((a) => a.id === event.agent && a.kind === "villager")
  ) {
    return {
      state: parent,
      receipt: {
        kind: event.kind,
        code: null,
        refused: true,
        reason: "unknown_villager",
        tick: parent.tick,
        hash: parent.hash,
      },
    };
  }
  if (event.kind === "ticks") {
    sim.tick(event.count);
    work.ticks += event.count;
    assert(sim.tickCount() === parent.tick + event.count, "clock divergence");
  } else {
    const c =
      event.kind === "call"
        ? { cmd: "call", agent: event.agent, x: event.x, z: event.z }
        : { cmd: "set_weather", kind: event.weather };
    const r = sim.command(c);
    work.commands++;
    assert(
      r && Number.isSafeInteger(r.code) && typeof r.ok === "boolean" && r.ok === r.code >= 0,
      "command receipt",
    );
    result = r.code;
    if (!r.ok) {
      refused = true;
      reason = "source_rejected";
      // Rejected commands may have mutated the source. Never cache that state.
      restore(sim, parent);
      work.restores++;
    } else assert(sim.tickCount() === parent.tick, "command changed clock");
  }
  const state = checkpoint(sim);
  return {
    state,
    receipt: {
      kind: event.kind,
      code: result,
      refused,
      reason,
      tick: state.tick,
      hash: state.hash,
    },
  };
}
const copyStep = (node) => ({ receipt: { ...node.receipt }, bytes: node.state.bytes.slice() });
const makeNode = (state, receipt = null) => ({ state, receipt, children: new Map() });
const counts = () => ({
  ticks: 0,
  commands: 0,
  restores: 0,
  cacheHits: 0,
  reusedTicks: 0,
  reusedCommands: 0,
  reset: false,
  stateJoins: 0,
  rootReused: false,
});
export class ResidentDag {
  #sim;
  #genesis;
  #loaded;
  #root = null;
  #nodes = 0;
  #bytes = 0;
  #faulted = false;
  #limit;
  #byteLimit;
  #mode;
  #states = new Map();
  #edges = 0;
  #saturated = false;
  constructor(token, sim, limit, byteLimit, mode) {
    assert(token === OWNER, "exclusive runtime required");
    this.#sim = sim;
    this.#genesis = checkpoint(sim);
    this.#loaded = this.#genesis;
    this.#limit = limit;
    this.#byteLimit = byteLimit;
    this.#mode = mode;
  }
  // Source bytes are copied into an exclusively owned runtime. The caller
  // must supply expected hashes from trusted pinned metadata, not arbitrary
  // self-reported identities. No cache is shared across factory calls.
  static async create(source, limit = MAX_NODES, byteLimit = MAX_BYTES, mode = "prefix") {
    assert(mode === "prefix" || mode === "state", "cache mode");
    assert(bounded(limit, 0, MAX_NODES) && bounded(byteLimit, MAX_SAVE, MAX_BYTES), "cache budget");
    return (await ResidentDag.prepare(source)).create(limit, byteLimit, mode);
  }
  // Only immutable source code and bound input bytes are retained. The
  // compiled factory creates a new WASM memory for every graph or reader.
  static async prepare({ wasm, worldText, grid, seed, expected, componentMode = 0 }) {
    assert(componentMode === 0 || componentMode === 4, "component mode");
    assert(
      wasm instanceof Uint8Array &&
        grid instanceof Uint8Array &&
        typeof worldText === "string" &&
        bounded(seed, 0, Number.MAX_SAFE_INTEGER),
      "invalid source",
    );
    wasm = wasm.slice();
    grid = grid.slice();
    const pins = expected && { ...expected };
    assert(
      pins &&
        (await sha(wasm)) === pins.wasm &&
        (await sha(grid)) === pins.grid &&
        (await sha(new TextEncoder().encode(worldText))) === pins.world,
      "source binding",
    );
    const world = JSON.parse(worldText);
    assert(world.seed === seed, "seed binding");
    const factory = await prepareVerifiedWasmSim(wasm.slice().buffer);
    const instantiate = () =>
      factory({ world, worldText, gridBytes: grid.slice().buffer }, { seed, componentMode });
    return Object.freeze({
      instantiate,
      async create(limit = MAX_NODES, byteLimit = MAX_BYTES, mode = "prefix") {
        assert(mode === "prefix" || mode === "state", "cache mode");
        assert(
          bounded(limit, 0, MAX_NODES) && bounded(byteLimit, MAX_SAVE, MAX_BYTES),
          "cache budget",
        );
        return new ResidentDag(OWNER, await instantiate(), limit, byteLimit, mode);
      },
      async createVerifier(limit = MAX_NODES, byteLimit = MAX_BYTES) {
        assert(
          bounded(limit, 0, MAX_NODES) && bounded(byteLimit, MAX_SAVE, MAX_BYTES),
          "verification budget",
        );
        assert(!componentMode, "verifier requires original execution");
        return new ResidentReplayVerifier(OWNER, await instantiate(), limit, byteLimit);
      },
    });
  }
  static async createVerifier(source, limit = MAX_NODES, byteLimit = MAX_BYTES) {
    assert(
      bounded(limit, 0, MAX_NODES) && bounded(byteLimit, MAX_SAVE, MAX_BYTES),
      "verification budget",
    );
    assert(!source.componentMode, "verifier requires original execution");
    return (await ResidentDag.prepare(source)).createVerifier(limit, byteLimit);
  }
  // A calibration pair divides the existing graph cache budget. After the
  // losing instance is discarded, the surviving graph may use the original
  // bounded single-graph capacity; no retained state is reinterpreted.
  finishCalibration() {
    assert(
      !this.#faulted && this.#limit === 512 && this.#byteLimit === 32 * 1024 * 1024,
      "calibration budget",
    );
    this.#limit = MAX_NODES;
    this.#byteLimit = MAX_BYTES;
  }
  get componentStats() {
    return this.#sim.componentStats?.() ?? { pathsFresh: 0, pathsReused: 0 };
  }
  get size() {
    return { nodes: this.#nodes, bytes: this.#bytes, faulted: this.#faulted };
  }
  genesis() {
    assert(!this.#faulted, "predictor faulted");
    return { ...this.#genesis, bytes: this.#genesis.bytes.slice() };
  }
  clear() {
    this.#root = null;
    this.#nodes = 0;
    this.#bytes = 0;
    this.#states.clear();
    this.#edges = 0;
    this.#saturated = false;
  }
  #load(state, work) {
    if (sameState(this.#loaded, state)) return;
    this.#loaded = null;
    restore(this.#sim, state);
    this.#loaded = state;
    work.restores++;
  }
  #advance(event, parent, work) {
    this.#load(parent, work);
    this.#loaded = null;
    const result = apply(this.#sim, event, parent, work);
    this.#loaded = result.state;
    return result;
  }
  // The source hash is only a bucket index, never an equality proof.
  #lookup(state) {
    const key = state.tick + ":" + state.hash + ":" + state.bytes.length;
    return this.#states.get(key)?.find((n) => eq(n.state.bytes, state.bytes));
  }
  #intern(state) {
    const existing = this.#lookup(state);
    if (existing) return { node: existing, joined: true };
    const node = { state, children: new Map(), retained: false };
    if (this.#nodes < this.#limit && this.#bytes + state.bytes.length <= this.#byteLimit) {
      const key = state.tick + ":" + state.hash + ":" + state.bytes.length;
      const bucket = this.#states.get(key) ?? [];
      bucket.push(node);
      this.#states.set(key, bucket);
      node.retained = true;
      this.#nodes++;
      this.#bytes += state.bytes.length;
    } else this.#saturated = true;
    return { node, joined: false };
  }
  #evaluateState(root, branches, work) {
    let outputBytes = 0;
    const results = [];
    let start = this.#lookup(root);
    work.rootReused = Boolean(start);
    if (!start) {
      this.#load(root, work);
      start = this.#intern(root).node;
    }
    // A changed root does not invalidate unrelated, exact states. Edges
    // are scoped to this exclusively owned, source-bound simulator.
    for (const branch of branches) {
      let node = start;
      const trace = [];
      for (const event of branch) {
        const key = JSON.stringify(event);
        let edge = node.children.get(key);
        if (edge) {
          work.cacheHits++;
          if (event.kind === "ticks") work.reusedTicks += event.count;
          else if (edge.receipt.code !== null) work.reusedCommands++;
        } else {
          const result = this.#advance(event, node.state, work);
          const target = this.#intern(result.state);
          if (target.joined) work.stateJoins++;
          edge = { node: target.node, receipt: result.receipt };
          // Separate edge budget: many histories can converge on one state.
          if (node.retained && target.node.retained && this.#edges < this.#limit) {
            node.children.set(key, edge);
            this.#edges++;
          } else this.#saturated = true;
        }
        node = edge.node;
        outputBytes += node.state.bytes.length;
        assert(outputBytes <= MAX_BYTES, "output state budget");
        trace.push(copyStep({ state: node.state, receipt: edge.receipt }));
        if (edge.receipt.refused) break;
      }
      results.push({
        trace,
        completed: trace.length === branch.length && !trace.at(-1).receipt.refused,
      });
    }
    this.#load(root, work);
    return { results, work };
  }
  evaluate(rootInput, input) {
    assert(!this.#faulted, "predictor faulted");
    const root = validRoot(rootInput),
      branches = validate(root, input),
      work = counts(),
      results = [];
    let outputBytes = 0;
    try {
      if (this.#mode === "state" && this.#limit > 0) {
        // Reclaim a saturated session at a request boundary, never while a
        // result is being built. Old receipts are not needed for correctness.
        if (this.#saturated) {
          this.clear();
          work.reset = true;
        }
        return this.#evaluateState(root, branches, work);
      }
      if (
        !this.#root ||
        this.#root.state.tick !== root.tick ||
        this.#root.state.hash !== root.hash ||
        !eq(this.#root.state.bytes, root.bytes)
      ) {
        this.#load(root, work);
        this.clear();
        this.#root = makeNode(root);
        this.#nodes = 0;
        this.#bytes = root.bytes.length;
        work.reset = true;
      }
      for (const branch of branches) {
        let node = this.#root,
          cachable = true;
        const trace = [];
        for (const event of branch) {
          const key = JSON.stringify(event);
          let next = cachable ? node.children.get(key) : undefined;
          if (next) {
            work.cacheHits++;
            if (event.kind === "ticks") work.reusedTicks += event.count;
            else if (next.receipt.code !== null) work.reusedCommands++;
          } else {
            const r = this.#advance(event, node.state, work);
            next = makeNode(r.state, r.receipt);
            if (
              cachable &&
              this.#nodes < this.#limit &&
              this.#bytes + next.state.bytes.length <= this.#byteLimit
            ) {
              node.children.set(key, next);
              this.#nodes++;
              this.#bytes += next.state.bytes.length;
            } else cachable = false;
          }
          node = next;
          outputBytes += node.state.bytes.length;
          assert(outputBytes <= MAX_BYTES, "output state budget");
          trace.push(copyStep(node));
          if (node.receipt.refused) break;
        }
        results.push({
          trace,
          completed: trace.length === branch.length && !trace.at(-1).receipt.refused,
        });
      }
      // The private runtime is restored to the exact supplied root. Returned
      // state bytes are copies, so caller mutation cannot poison the cache.
      this.#load(root, work);
      return { results, work };
    } catch (e) {
      this.clear();
      this.#loaded = null;
      this.#faulted = true;
      throw e;
    }
  }
}

// Independent exact-edge verifier. Only source-executed, byte-matched edges
// enter this bounded private store. No trust in a candidate hash alone.
export class ResidentReplayVerifier {
  #sim;
  #loaded;
  #limit;
  #byteLimit;
  #records = new Map();
  #saturated = false;
  #count = 0;
  #bytes = 0;
  #faulted = false;
  constructor(token, sim, limit, byteLimit) {
    assert(token === OWNER, "exclusive verifier required");
    this.#sim = sim;
    this.#loaded = checkpoint(sim);
    this.#limit = limit;
    this.#byteLimit = byteLimit;
  }
  #load(state, work) {
    if (sameState(this.#loaded, state)) return;
    this.#loaded = null;
    restore(this.#sim, state);
    this.#loaded = state;
    work.restores++;
  }
  get size() {
    return { records: this.#count, bytes: this.#bytes, faulted: this.#faulted };
  }
  clear() {
    this.#records.clear();
    this.#saturated = false;
    this.#count = 0;
    this.#bytes = 0;
  }
  // Explicit field checks avoid any reliance on object insertion order.
  #match(step, record) {
    const r = step?.receipt;
    assert(
      r &&
        exactKeys(r, ["kind", "code", "refused", "reason", "tick", "hash"]) &&
        Object.keys(record.receipt).every((k) => Object.is(r[k], record.receipt[k])) &&
        step.bytes instanceof Uint8Array &&
        eq(step.bytes, record.state.bytes),
      "Forecast replay mismatch",
    );
  }
  #execute(event, parent, work) {
    let code = null,
      refused = false,
      reason = null;
    if (event.kind === "ticks") {
      this.#sim.tick(event.count);
      work.freshTicks += event.count;
      assert(this.#sim.tickCount() === parent.tick + event.count, "Verification clock divergence");
    } else if (
      event.kind === "call" &&
      !this.#sim.snapshot().agents.some((a) => a.kind === "villager" && a.id === event.agent)
    ) {
      refused = true;
      reason = "unknown_villager";
    } else {
      const payload =
        event.kind === "weather"
          ? { cmd: "set_weather", kind: event.weather }
          : { cmd: "call", agent: event.agent, x: event.x, z: event.z };
      const r = this.#sim.command(payload);
      work.freshCommands++;
      assert(
        Number.isSafeInteger(r?.code) && typeof r.ok === "boolean" && r.ok === r.code >= 0,
        "Verification command receipt",
      );
      code = r.code;
      if (!r.ok) {
        refused = true;
        reason = "source_rejected";
        restore(this.#sim, parent);
        work.restores++;
      } else assert(this.#sim.tickCount() === parent.tick, "Verification command clock");
    }
    const state = checkpoint(this.#sim);
    return {
      state,
      receipt: { kind: event.kind, code, refused, reason, tick: state.tick, hash: state.hash },
    };
  }
  verify(rootInput, input, results) {
    assert(!this.#faulted, "Verifier faulted");
    const root = validRoot(rootInput),
      branches = validate(root, input);
    const work = {
      freshTicks: 0,
      reusedTicks: 0,
      freshCommands: 0,
      reusedCommands: 0,
      checked: 0,
      reusedEdges: 0,
      restores: 0,
    };
    try {
      assert(
        Array.isArray(results) && results.length === branches.length,
        "Forecast branch mismatch",
      );
      // Saturated stores must admit new source-confirmed transitions later.
      if (this.#limit > 0 && this.#saturated) this.clear();
      this.#load(root, work);
      let outputBytes = 0;
      for (let i = 0; i < branches.length; i++) {
        const branch = branches[i],
          result = results[i];
        assert(
          result &&
            Array.isArray(result.trace) &&
            result.trace.length > 0 &&
            result.trace.length <= branch.length &&
            typeof result.completed === "boolean",
          "Forecast trace mismatch",
        );
        let parent = root,
          refused = false;
        for (let j = 0; j < branch.length; j++) {
          assert(!refused && j < result.trace.length, "Forecast trace truncated");
          const event = branch[j],
            step = result.trace[j];
          assert(
            step?.bytes instanceof Uint8Array &&
              step.bytes.length > 0 &&
              step.bytes.length <= MAX_SAVE,
            "Invalid forecast step",
          );
          outputBytes += step.bytes.length;
          assert(outputBytes <= MAX_BYTES, "Verification output budget");
          const key =
            parent.tick +
            ":" +
            parent.hash +
            ":" +
            parent.bytes.length +
            ":" +
            JSON.stringify(event);
          let record = this.#records.get(key)?.find((r) => eq(r.parent.bytes, parent.bytes));
          if (record) {
            this.#match(step, record);
            work.reusedEdges++;
            if (event.kind === "ticks") work.reusedTicks += event.count;
            else if (record.receipt.code !== null) work.reusedCommands++;
          } else {
            this.#load(parent, work);
            this.#loaded = null;
            record = { parent, ...this.#execute(event, parent, work) };
            this.#match(step, record);
            this.#loaded = record.state;
            const size = parent.bytes.length + record.state.bytes.length;
            if (this.#count < this.#limit && this.#bytes + size <= this.#byteLimit) {
              const bucket = this.#records.get(key) ?? [];
              bucket.push(record);
              this.#records.set(key, bucket);
              this.#count++;
              this.#bytes += size;
            } else if (this.#limit > 0) this.#saturated = true;
          }
          work.checked++;
          parent = record.state;
          refused = record.receipt.refused;
          if (refused) {
            assert(j + 1 === result.trace.length && !result.completed, "Forecast refusal mismatch");
            break;
          }
          if (j + 1 === branch.length)
            assert(
              result.trace.length === branch.length && result.completed,
              "Forecast completion mismatch",
            );
        }
      }
      this.#load(root, work);
      return work;
    } catch (error) {
      this.clear();
      this.#loaded = null;
      this.#faulted = true;
      throw error;
    }
  }
}
