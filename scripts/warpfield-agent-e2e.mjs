#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright";
import { checkedOutputPath, checkedUrl } from "./browser-guard.mjs";

const root = realpathSync(process.cwd());
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:8080/");
const reportPath = checkedOutputPath(
  process.argv[3] || resolve(root, "screenshots/warpfield-agent-e2e.json"),
  ["/workspace", root],
  "E2E report",
);
const base = reportPath.replace(/\.json$/i, "");
const panelScreenshot = checkedOutputPath(`${base}-panel.png`, ["/workspace", root]);
const boostScreenshot = checkedOutputPath(`${base}-boost.png`, ["/workspace", root]);
mkdirSync(dirname(reportPath), { recursive: true });

const errors = { consoleErrors: [], pageErrors: [] };
const report = { url, checks: {}, errors, screenshots: { panelScreenshot, boostScreenshot } };
let browser;

function check(name, value) {
  report.checks[name] = value;
  return value;
}

try {
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("console", (message) => {
    if (message.type() === "error") errors.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => errors.pageErrors.push(String(error?.message || error)));

  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  assert.equal(response?.status(), 200);
  await page.waitForFunction(() => Boolean(window.warpfield?.executeV2), null, {
    timeout: 15_000,
  });
  await page.waitForFunction(() => Boolean(window.warpfield?.ready?.()), null, {
    timeout: 15_000,
  });

  const descriptor = await page.evaluate(() => window.warpfield.describe());
  assert.equal(descriptor.protocols[0], "warpfield.agent.v2");
  check("descriptor", descriptor);

  const first = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-pose",
      command: { op: "pose" },
    }),
  );
  assert.equal(first.status, "completed");
  assert.equal(first.replayed, false);
  assert.equal(first.result.ok, true);

  const retry = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-pose",
      command: { op: "pose" },
    }),
  );
  assert.equal(retry.replayed, true);
  assert.equal(retry.budget.charged, 0);
  check("idempotentRetry", retry);

  const conflict = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-pose",
      command: { op: "chart" },
    }),
  );
  assert.equal(conflict.status, "rejected");
  assert.match(conflict.result.error || "", /different command/);
  check("requestConflict", conflict);

  const completed = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-completed-motion",
      command: { op: "steer", x: 0.4, y: -0.2, seconds: 0.2, wait: true },
    }),
  );
  assert.equal(completed.status, "completed");
  assert.equal(completed.result.motion?.status, "completed");
  check("completedMotion", completed.result.motion);

  const interruptedPromise = page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-interrupted-motion",
      command: { op: "steer", x: -0.8, y: 0.3, seconds: 4, wait: true },
    }),
  );
  await page.waitForTimeout(120);
  await page.mouse.move(640, 400);
  await page.mouse.move(1100, 400, { steps: 2 });
  const interrupted = await interruptedPromise;
  assert.equal(interrupted.result.motion?.status, "interrupted");
  check("interruptedMotion", interrupted.result.motion);

  await page.mouse.move(640, 400);
  await page.waitForTimeout(50);
  const scheduled = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-released-motion",
      command: { op: "steer", x: 0.5, y: 0.5, seconds: 4 },
    }),
  );
  assert.equal(scheduled.result.motion?.status, "scheduled");
  const released = await page.evaluate(() =>
    window.warpfield.executeV2({
      protocol: "warpfield.agent.v2",
      requestId: "e2e-release",
      command: { op: "release" },
    }),
  );
  assert.equal(released.result.motion?.status, "released");
  check("releasedMotion", released.result.motion);

  const legacy = await page.evaluate(() => window.warpfield.execute({ op: "pose" }));
  assert.equal(legacy.ok, true);
  assert.equal(legacy.protocol, "warpfield.agent.v1");
  check("legacyPose", legacy.pose);

  const descriptorResponse = await page.request.get(new URL("agent.json", url).toString());
  assert.equal(descriptorResponse.status(), 200);
  const descriptorJson = await descriptorResponse.json();
  assert.equal(descriptorJson.preferred, "warpfield.agent.v2");
  check("agentJson", {
    preferred: descriptorJson.preferred,
    operations: descriptorJson.ops.length,
  });

  await page.getByRole("button", { name: "Agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Agent protocol" });
  await dialog.waitFor({ state: "visible" });
  await dialog.locator("textarea").fill('{ "op": "pose" }');
  await dialog.getByRole("button", { name: "Run with receipt" }).click();
  await dialog.locator("pre").waitFor({ state: "visible" });
  const panelResult = await dialog.locator("pre").innerText();
  assert.match(panelResult, /warpfield\.agent\.v2/);
  assert.match(panelResult, /"status": "completed"/);
  await page.screenshot({ path: panelScreenshot, fullPage: false });
  check("agentPanel", "completed receipt rendered");
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.mouse.move(640, 400);
  await page.mouse.down();
  await page.waitForTimeout(500);
  await page.screenshot({ path: boostScreenshot, fullPage: false });
  await page.mouse.up();
  check("boostInteraction", "pointer boost held for 500 ms");

  const agentPageResponse = await page.goto(new URL("agent", url).toString(), {
    waitUntil: "domcontentloaded",
  });
  assert.equal(agentPageResponse?.status(), 200);
  await page.getByRole("heading", { name: "Agent protocol" }).waitFor();
  assert.match(await page.locator("body").innerText(), /idempotent execution receipt/i);
  check("agentRoute", "rendered");

  assert.deepEqual(errors, { consoleErrors: [], pageErrors: [] });
  report.ok = true;
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.ok = false;
  report.error = String(error?.stack || error?.message || error);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close();
}
