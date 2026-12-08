import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { readAtlasCheckpoint } from "./atlas-checkpoint-reader.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:8081/atlas");
const nativeGpu = process.env.ATLAS_NATIVE_GPU === "1";
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  channel: process.env.ATLAS_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
  args: nativeGpu ? ["--enable-webgl"] : ["--enable-webgl", "--use-angle=swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [],
    consoleErrors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  const ready = () => page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const digest = () => page.getByTestId("atlas-digest").innerText();
  const preview = async () => {
    await button("Preview expedition").click();
    const p = page.getByTestId("atlas-preview");
    await p.waitFor();
    return p.innerText();
  };
  const store = () => page.evaluate(readAtlasCheckpoint);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await ready();
  const gpu = await page.getByLabel("Living Atlas three-dimensional scene").evaluate((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  assert.ok(gpu);
  if (nativeGpu) assert.doesNotMatch(gpu, /swiftshader|llvmpipe|software/i);
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  const initial = await digest();
  assert.match(await preview(), /415 ticks/);
  await button("Save preview itinerary").click();
  assert.equal(await digest(), initial);
  await button("Remove berries-2").click();
  await button("Remove berries-1").click();
  await preview();
  await page.getByLabel("Flight playback", { exact: true }).selectOption("4");
  await button("Confirm flight").click();
  await page.getByTestId("atlas-last-receipt").waitFor({ timeout: 120000 });
  const after = await digest();
  assert.notEqual(after, initial);
  assert.equal((await store()).receipts.length, 1);
  await button("Reopen saved itinerary 1").click();
  await button("Remove barn").click();
  assert.equal(await button("Confirm flight").count(), 0);
  const continued = await preview();
  assert.match(continued, /0 newly simulated candidate steps/);
  assert.match(continued, /2 verified reused stops/);
  assert.equal(await digest(), after);
  await button("Confirm flight").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="atlas-digest"]')?.textContent === "36f3596972efa2d6",
    undefined,
    { timeout: 120000 },
  );
  await page.waitForFunction(
    () => {
      const key = Object.keys(localStorage).find((k) =>
        k.startsWith("warpfield.atlas.experience.v1."),
      );
      return key && JSON.parse(localStorage.getItem(key)).receipts.length === 2;
    },
    undefined,
    { timeout: 30000 },
  );
  const final = await store();
  assert.equal(final.receipts[1].actualEnd, "36f3596972efa2d6");
  assert.deepEqual(final.receipts[1].completedVisits, ["berries-1", "berries-2"]);
  await page.reload({ waitUntil: "domcontentloaded" });
  await ready();
  assert.equal(await digest(), final.receipts[1].actualEnd);
  assert.deepEqual((await store()).receipts, final.receipts);
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(
    JSON.stringify({
      verified: true,
      initial,
      after,
      final: final.receipts[1].actualEnd,
      reusedStops: 2,
      newCandidateSteps: 0,
      receipts: 2,
      reloadVerified: true,
      gpu,
      errors,
      consoleErrors,
    }),
  );
} finally {
  await browser.close();
}
