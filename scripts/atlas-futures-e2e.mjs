import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { readAtlasCheckpoint } from "./atlas-checkpoint-reader.mjs";

const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18207/atlas");
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  channel: process.env.ATLAS_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
  args: ["--enable-webgl"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  await page.getByLabel("Resident", { exact: true }).selectOption({ index: 1 });
  const button = page.getByTestId("atlas-resident-forecast");
  assert.ok(await button.isEnabled());
  const digest = await page.getByTestId("atlas-digest").innerText();
  await button.click();
  const result = page.getByTestId("atlas-forecast-result");
  await result.waitFor({ timeout: 20000 });
  const text = await result.innerText();
  if (process.env.ATLAS_COMPONENT_EXPECTED === "1")
    assert.ok(text.includes("path searches reused"), text);
  for (const label of [
    "No dispatch",
    "Dispatch now",
    "Dispatch after 4 s",
    "Dispatch after 8 s",
    "Exact replay verified",
  ])
    assert.ok(text.includes(label), label);
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  assert.equal(await page.getByTestId("resident-command").count(), 0);
  assert.ok(await button.isEnabled());
  await button.click();
  await result.waitFor({ timeout: 20000 });
  const second = await result.innerText();
  if (process.env.ATLAS_COMPONENT_EXPECTED === "1")
    assert.ok(second.includes("path searches reused"), second);
  assert.ok(second.includes("Exact replay verified"));
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  assert.equal(await page.getByTestId("resident-command").count(), 0);
  const before = Number(await page.getByTestId("atlas-metrics").getAttribute("data-frames"));
  await page.waitForFunction(
    (n) =>
      Number(document.querySelector('[data-testid="atlas-metrics"]')?.getAttribute("data-frames")) >
      n,
    before,
  );
  await page.waitForTimeout(5500);
  const saved = await page.evaluate(readAtlasCheckpoint);
  assert.equal(saved.receipts.length, 0);
  assert.equal(saved.residentTimeline.events.length, 0);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: text,
      secondResult: second,
      flightDigest: digest,
      liveCommands: 0,
      pageErrors: errors,
      framesContinued: true,
    }),
  );
} finally {
  await browser.close();
}
