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
  executablePath: process.env.ATLAS_CHROMIUM_PATH || undefined,
  args: nativeGpu
    ? ["--enable-webgl"]
    : ["--enable-webgl", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [],
    consoleErrors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const ready = () => page.getByTestId("atlas-ready").waitFor({ timeout: 60000 });
  await ready();
  const gpu = await page.getByLabel("Living Atlas three-dimensional scene").evaluate((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
      renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    };
  });
  assert.ok(gpu);
  if (nativeGpu) assert.doesNotMatch(gpu.renderer, /swiftshader|llvmpipe|software/i);
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  const digest = await page.getByTestId("atlas-digest").innerText();
  const preview = async () => {
    await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
    const result = page.getByTestId("atlas-preview");
    await result.waitFor();
    assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
    return result.innerText();
  };
  // A brand-new context has no browser-persisted route or proof.
  assert.equal(
    await page.evaluate(() =>
      Object.keys(localStorage).some((k) => k.startsWith("warpfield.atlas.plans.v1.")),
    ),
    false,
  );
  const first = await preview();
  assert.match(first, /415 ticks/);
  assert.match(first, /0 newly simulated candidate steps/);
  assert.match(first, /3 verified reused stops/);
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 1);
  // Reload without saving anything. The release catalog, not local storage, must serve the preview.
  await page.reload({ waitUntil: "domcontentloaded" });
  await ready();
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 0);
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  assert.match(await preview(), /0 newly simulated candidate steps/);
  await page.getByRole("button", { name: "Save preview itinerary", exact: true }).click();
  const hints = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((k) => k.startsWith("warpfield.atlas.plans.v1."));
    return k ? JSON.parse(localStorage.getItem(k)) : null;
  });
  assert.equal(hints.schema, "warpfield.atlas.plans/v1");
  assert.equal(hints.plans.length, 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await ready();
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 0);
  assert.match(await preview(), /0 newly simulated candidate steps/);
  await page.getByLabel("Dwell ticks for stop 1", { exact: true }).selectOption("60");
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 0);
  const adapted = await preview();
  assert.match(adapted, /472 ticks/);
  assert.match(adapted, /0 newly simulated candidate steps/);
  assert.match(adapted, /3 verified reused stops/);
  const saved = await page.evaluate(readAtlasCheckpoint);
  assert.equal(saved?.receipts.length ?? 0, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(
    JSON.stringify({
      verified: true,
      initialDigest: digest,
      retainedAcrossReload: true,
      firstPreviewCandidateSteps: 0,
      reloadWithoutSavedHints: true,
      editedDwell: 60,
      adaptedTicks: 472,
      additionalCandidateSteps: 0,
      liveReceipts: 0,
      errors,
      consoleErrors,
      gpu,
      nativeGpuRequested: nativeGpu,
      browserSandboxRequested: true,
    }),
  );
} finally {
  await browser.close();
}
