import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:19283/atlas");
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  chromiumSandbox: true,
  args: ["--enable-webgl"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    let gl = null,
      ext = null,
      active = null,
      draws = 0,
      pending = [];
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      const result = orig.call(this, type, ...args);
      if (
        type === "webgl2" &&
        result &&
        this.getAttribute("aria-label") === "Living Atlas three-dimensional scene" &&
        !gl
      ) {
        gl = result;
        ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      }
      return result;
    };
    for (const name of [
      "drawArrays",
      "drawElements",
      "drawArraysInstanced",
      "drawElementsInstanced",
      "drawRangeElements",
    ]) {
      const orig = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (this === gl) draws++;
        return orig.apply(this, args);
      };
    }
    const raf = window.requestAnimationFrame.bind(window);
    function drain() {
      if (!active || !gl || !ext) return;
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) active.disjoint = true;
      pending = pending.filter((q) => {
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        gl.deleteQuery(q);
        if (Number.isFinite(ns) && ns > 0) active.gpu.push(ns / 1e6);
        else active.invalid++;
        return false;
      });
    }
    window.requestAnimationFrame = (cb) =>
      raf((time) => {
        if (!active || !gl) return cb(time);
        drain();
        if (active.cpu.length >= active.limit) return cb(time);
        let q = null;
        if (ext && pending.length < 16) {
          q = gl.createQuery();
          gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        }
        draws = 0;
        const start = performance.now();
        try {
          return cb(time);
        } finally {
          const elapsed = performance.now() - start;
          if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
          if (draws > 0) {
            active.cpu.push(elapsed);
            if (active.last !== null) active.interval.push(time - active.last);
            active.last = time;
            if (q) pending.push(q);
            else active.noQuery++;
          } else if (q) gl.deleteQuery(q);
        }
      });
    window.__atlasGpuMeasure = {
      start(limit) {
        if (active || pending.length || !gl) throw Error("Measurement not ready");
        active = {
          limit,
          cpu: [],
          gpu: [],
          interval: [],
          last: null,
          disjoint: false,
          invalid: 0,
          noQuery: 0,
        };
      },
      status() {
        drain();
        return active ? { count: active.cpu.length, pending: pending.length } : null;
      },
      finish() {
        drain();
        if (!active || active.cpu.length < active.limit || pending.length)
          throw Error("Incomplete measurement");
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        const out = {
          ...active,
          timerSupported: !!ext,
          counterBits: ext ? gl.getQuery(ext.TIME_ELAPSED_EXT, ext.QUERY_COUNTER_BITS_EXT) : null,
          renderer: debug
            ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
            : gl.getParameter(gl.RENDERER),
        };
        active = null;
        return out;
      },
    };
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  const results = [];
  const quantile = (a, q) =>
    a.length ? [...a].sort((a, b) => a - b)[Math.ceil(a.length * q) - 1] : null;
  const stats = (a) => ({ count: a.length, p50: quantile(a, 0.5), p95: quantile(a, 0.95) });
  for (const tier of ["low", "medium", "high"]) {
    await page.getByLabel("Render quality", { exact: true }).selectOption(tier);
    // Warm up actual frames after each target allocation / shader change.
    const before = Number(await page.getByTestId("atlas-metrics").getAttribute("data-frames"));
    await page.waitForFunction(
      (n) =>
        Number(
          document.querySelector('[data-testid="atlas-metrics"]')?.getAttribute("data-frames"),
        ) >=
        n + 30,
      before,
      { timeout: 90000 },
    );
    await page.evaluate(() => window.__atlasGpuMeasure.start(90));
    await page.waitForFunction(
      () => {
        const s = window.__atlasGpuMeasure.status();
        return s?.count === 90 && s.pending === 0;
      },
      null,
      { timeout: 120000 },
    );
    const raw = await page.evaluate(() => window.__atlasGpuMeasure.finish());
    assert.doesNotMatch(raw.renderer, /swiftshader|llvmpipe|software/i);
    assert.equal(raw.cpu.length, 90);
    const valid = raw.timerSupported && !raw.disjoint && raw.invalid === 0 && raw.gpu.length === 90;
    results.push({
      tier,
      renderer: raw.renderer,
      timerSupported: raw.timerSupported,
      counterBits: raw.counterBits,
      gpuQualified: valid,
      disjoint: raw.disjoint,
      invalid: raw.invalid,
      noQuery: raw.noQuery,
      gpuMs: valid ? stats(raw.gpu) : null,
      rafCallbackMs: stats(raw.cpu),
      frameIntervalMs: stats(raw.interval),
      raw,
    });
    console.log(
      JSON.stringify({
        tier,
        gpuQualified: valid,
        gpuMs: results.at(-1).gpuMs,
        rafCallbackMs: results.at(-1).rafCallbackMs,
        frameIntervalMs: results.at(-1).frameIntervalMs,
      }),
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        schema: "warpfield.atlas.gpu-timing/v1",
        viewport: { width: 1280, height: 800 },
        samplesPerTier: 90,
        errors,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
