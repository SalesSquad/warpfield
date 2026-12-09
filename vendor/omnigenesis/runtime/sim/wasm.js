// og-sim wasm32 adapter: the C ABI from docs/SPEC.md section 2 (no wasm-bindgen).
//   og_alloc(len)->ptr, og_free(ptr,len), og_create(grid_ptr,grid_len,world_ptr,world_len,seed:u64)->i32,
//   og_tick(n), og_command(ptr,len)->i32, og_snapshot()->u64 (ptr<<32|len), og_save()->u64,
//   og_restore(ptr,len)->i32, og_hash()->u64.  Optional: og_tick_count()->u64.
const enc = new TextEncoder();
const dec = new TextDecoder();

async function prepare(bytes,verified) {
  if (bytes.byteLength < 8) throw new Error('og_sim.wasm: empty');
  const mod = await WebAssembly.compile(bytes);
  if(WebAssembly.Module.imports(mod).length)throw Error('unexpected og-sim imports');
  // Immutable compiled module, separate source-created WASM memory per call.
  return (pkg,{seed,componentMode=0}={}) => instantiate(pkg,mod,{seed,componentMode,verified});
}
export async function prepareVerifiedWasmSim(verifiedBytes) {
  if(!(verifiedBytes instanceof ArrayBuffer))throw Error('expected verified wasm bytes');
  return prepare(verifiedBytes,true);
}
export async function createWasmSim(pkg, { seed, url = 'og_sim.wasm', verifiedBytes, componentMode = 0 } = {}) {
  const bytes = verifiedBytes ?? await fetch(url).then(r=>{if(!r.ok)throw Error('og_sim.wasm: HTTP '+r.status);return r.arrayBuffer()});
  const factory=await prepare(bytes,Boolean(verifiedBytes));
  return factory(pkg,{seed,componentMode});
}
async function instantiate(pkg,mod,{seed,componentMode,verified}){
  const inst=await WebAssembly.instantiate(mod,{});
  const X = inst.exports;
  for (const f of ['og_alloc', 'og_free', 'og_create', 'og_tick', 'og_command', 'og_snapshot', 'og_save', 'og_restore', 'og_hash']) {
    if (typeof X[f] !== 'function') throw new Error(`og_sim.wasm: missing export ${f}`);
  }
  const mem = () => new Uint8Array(X.memory.buffer);
  const put = (u8) => {
    const p = X.og_alloc(u8.length);
    mem().set(u8, p);
    return p;
  };
  const take = (packed) => {
    const v = BigInt.asUintN(64, BigInt(packed));
    const ptr = Number(v >> 32n), len = Number(v & 0xffffffffn);
    return mem().slice(ptr, ptr + len);
  };
  const grid = new Uint8Array(pkg.gridBytes);
  const world = enc.encode(pkg.worldText);
  const gp = put(grid), wp = put(world);
  const rc = X.og_create(gp, grid.length, wp, world.length, BigInt.asUintN(64, BigInt(seed ?? pkg.world.seed ?? 0)));
  X.og_free(gp, grid.length); X.og_free(wp, world.length);
  if (rc !== 0) throw new Error(`og_create failed (${rc})`);
  if(componentMode!==0){
    if(componentMode!==4||!verified||typeof X.og_component_mode!=='function'||typeof X.og_component_stat!=='function'||X.og_component_mode(componentMode)!==0)throw Error('component forecast mode unavailable');
  }
  let tick = 0;
  const sim = {
    componentStats() { return componentMode===4 ? { pathsFresh:Number(X.og_component_stat(7)),pathsReused:Number(X.og_component_stat(8)) } : { pathsFresh:0,pathsReused:0 }; },
    kind: 'wasm',
    label: 'og-sim (wasm32, deterministic Rust core)',
    tick(n = 1) { if (n > 0) { X.og_tick(n >>> 0); tick += n; } },
    tickCount() { return X.og_tick_count ? Number(X.og_tick_count()) : tick; },
    command(obj) {
      const b = enc.encode(typeof obj === 'string' ? obj : JSON.stringify(obj));
      const p = put(b);
      const code = X.og_command(p, b.length);
      X.og_free(p, b.length);
      return { ok: code >= 0, code };
    },
    snapshotText() { return dec.decode(take(X.og_snapshot())); },
    snapshot() { const s = JSON.parse(this.snapshotText()); tick = s.tick; return s; },
    save() { return take(X.og_save()); },
    restore(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const p = put(u8);
      const code = X.og_restore(p, u8.length);
      X.og_free(p, u8.length);
      if (code >= 0) tick = this.tickCount();
      return code >= 0;
    },
    hash() { return BigInt.asUintN(64, BigInt(X.og_hash())).toString(16).padStart(16, '0'); },
  };
  return sim;
}
