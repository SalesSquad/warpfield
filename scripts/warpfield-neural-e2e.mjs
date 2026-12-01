import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18191/");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const wasmResponses = [];
  const apiCalls = [],
    errors = [];
  page.on("request", (r) => {
    if (/api\.x\.ai|api\.openai\.com|api\.anthropic\.com/i.test(r.url())) apiCalls.push(r.url());
  });
  page.on("response", (r) => {
    if (/warp_core.*\.wasm(?:\?|$)/.test(r.url())) wasmResponses.push(r.status());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.warpfield?.ready?.(), null, { timeout: 30000 });
  const command = async (requestId, command) =>
    page.evaluate(
      ({ requestId, command }) =>
        window.warpfield.executeV2({ protocol: "warpfield.agent.v2", requestId, command }),
      { requestId, command },
    );
  await command("neural-clear", { op: "clear-chart" });
  const initial = await command("authority-initial", { op: "pose" });
  assert.equal(initial.result.pose.authority.protocol, "warpfield.authority.v2");
  assert.match(initial.result.pose.authority.digest, /^[0-9a-f]{16}$/);
  const c = await command("neural-flight", {
    op: "clearance",
    wish: "take me left and up through icy blue",
    speak: false,
  });
  assert.equal(c.status, "completed");
  assert.equal(c.result.modelEvidence.backend, "browser-cpu");
  assert.equal(c.result.clearance.mood, "ice");
  assert.equal(c.result.motion.x, -0.65);
  assert.equal(c.result.motion.y, 0.55);
  assert.equal(c.budget.charged, 0);
  assert.equal(c.result.chart.places.length, 0);
  assert.ok(c.result.motion.authority.startTick >= initial.result.pose.authority.tick);
  const start = Date.now();
  let chart;
  do {
    await page.waitForTimeout(500);
    chart = await command("chart-" + Date.now(), { op: "chart" });
    if (chart.result.chart.places.some((p) => p.sector === c.result.clearance.sector)) break;
  } while (Date.now() - start < 45000);
  assert.ok(
    chart.result.chart.places.some((p) => p.sector === c.result.clearance.sector),
    "sector recorded only after motion completion",
  );
  const after = await command("authority-after", { op: "pose" });
  assert.ok(after.result.pose.authority.tick >= c.result.motion.authority.startTick + 480);
  assert.notEqual(after.result.pose.authority.digest, initial.result.pose.authority.digest);
  assert.notDeepEqual(after.result.pose.authority.position, initial.result.pose.authority.position);
  const steered = await command("authority-steer", {
    op: "steer",
    x: 0.4,
    y: 0,
    seconds: 0.2,
    wait: true,
  });
  assert.equal(steered.result.motion.status, "completed");
  assert.equal(
    steered.result.motion.authority.endTick - steered.result.motion.authority.startTick,
    12,
  );
  assert.notEqual(
    steered.result.motion.authority.startDigest,
    steered.result.motion.authority.endDigest,
  );
  assert.ok(steered.result.motion.authority.endPosition.every(Number.isFinite));
  const log = await command("neural-log", { op: "log", speak: false });
  assert.equal(log.status, "completed");
  assert.equal(log.result.modelEvidence.backend, "browser-cpu");
  assert.ok(log.result.entry.includes(c.result.clearance.sector));
  assert.equal(log.budget.charged, 0);
  assert.deepEqual(apiCalls, []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        ok: true,
        clearance: c.result.clearance,
        motion: c.result.motion,
        model: c.result.modelEvidence,
        log: log.result.entry,
        logModel: log.result.modelEvidence,
        providerRequests: 0,
        wasmResponses,
        initialAuthority: initial.result.pose.authority,
        afterAuthority: after.result.pose.authority,
        terminalMotion: steered.result.motion,
        chartPlaces: chart.result.chart.places.length,
        pageErrors: errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
