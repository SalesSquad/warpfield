import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18191/");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const apiCalls = [],
    errors = [];
  page.on("request", (r) => {
    if (/api\.x\.ai|api\.openai\.com|api\.anthropic\.com/i.test(r.url())) apiCalls.push(r.url());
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
  const start = Date.now();
  let chart;
  do {
    await page.waitForTimeout(500);
    chart = await command("chart-" + Date.now(), { op: "chart" });
    if (chart.result.chart.places.some((p) => p.sector === c.result.clearance.sector)) break;
  } while (Date.now() - start < 20000);
  assert.ok(
    chart.result.chart.places.some((p) => p.sector === c.result.clearance.sector),
    "sector recorded only after motion completion",
  );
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
