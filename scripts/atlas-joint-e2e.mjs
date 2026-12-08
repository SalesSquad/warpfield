import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { readAtlasCheckpoint, readAtlasManifest } from "./atlas-checkpoint-reader.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18207/atlas");
const nativeGpu = process.env.ATLAS_NATIVE_GPU === "1";
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  channel: process.env.ATLAS_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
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
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  const gpu = await page.getByLabel("Living Atlas three-dimensional scene").evaluate((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  });
  assert.ok(gpu);
  if (nativeGpu) assert.doesNotMatch(gpu.renderer, /swiftshader|llvmpipe|software/i);
  console.log("WEBGL_BACKEND", JSON.stringify(gpu));
  const store = () => page.evaluate(readAtlasCheckpoint);
  const manifest = () => page.evaluate(readAtlasManifest);
  const quality = page.getByLabel("Render quality", { exact: true });
  const nextFrame = async () => {
    const before = Number(await page.getByTestId("atlas-metrics").getAttribute("data-frames"));
    await page.waitForFunction(
      (n) =>
        Number(
          document.querySelector('[data-testid="atlas-metrics"]')?.getAttribute("data-frames"),
        ) > n,
      before,
    );
  };
  await quality.selectOption("low");
  await nextFrame();
  await quality.selectOption("medium");
  await nextFrame();
  await page.setViewportSize({ width: 1100, height: 760 });
  await nextFrame();
  await quality.selectOption("low");
  await nextFrame();
  await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  await page.getByTestId("atlas-preview").waitFor();
  await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  const reuse = page.getByTestId("atlas-reused-work");
  await reuse.waitFor();
  assert.match(await reuse.innerText(), /3 verified reused stops/);
  assert.match(
    await page.getByTestId("atlas-preview").innerText(),
    /0 newly simulated candidate steps/,
  );
  await page.getByLabel("Flight playback", { exact: true }).selectOption("4");
  await page.getByRole("button", { name: "Confirm flight", exact: true }).click();
  await page.getByTestId("atlas-last-receipt").waitFor({ timeout: 120000 });
  const first = await store(),
    r = first.receipts[0],
    events = first.residentTimeline.events;
  const firstManifest = await manifest();
  assert.equal(firstManifest.root.schema, "warpfield.atlas.checkpoint/v2");
  assert.equal(firstManifest.root.receipts.length, 1);
  assert.equal(firstManifest.root.events.length, 2);
  const anotherWriter = await page.evaluate(
    (key) => navigator.locks.request(key, { ifAvailable: true }, (lock) => !!lock),
    firstManifest.key,
  );
  assert.equal(anotherWriter, false);
  assert.equal(r.actualEnd, "36f3596972efa2d6");
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, "flight-start");
  assert.equal(events[1].kind, "flight-end");
  assert.equal(events[1].tick - events[0].tick, 207);
  assert.equal(r.observedResidentHash, events[1].residentHash);
  await page.getByTestId("atlas-ground-dispatch").click();
  await page.getByTestId("resident-command").waitFor();
  const after = await store(),
    calls = after.residentTimeline.events.filter((e) => e.kind === "call");
  const nextManifest = await manifest();
  assert.deepEqual(nextManifest.root.receipts, firstManifest.root.receipts);
  assert.deepEqual(nextManifest.root.events.slice(0, 2), firstManifest.root.events);
  assert.equal(nextManifest.root.events.length, 5);
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((e) => e.agent)).size, 3);
  assert.ok(
    calls.every((e) => e.survey.missionId === r.id && e.survey.flightDigest === r.actualEnd),
  );
  await page.getByText("Arrival verified", { exact: true }).first().waitFor({ timeout: 120000 });
  await page.screenshot({
    path: process.env.ATLAS_JOINT_SCREENSHOT || "/tmp/atlas-joint-preview.png",
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  await page.getByTestId("resident-command").waitFor();
  await page.getByText("Arrival verified", { exact: true }).first().waitFor({ timeout: 30000 });
  const final = await store();
  assert.equal(final.receipts[0].actualEnd, r.actualEnd);
  assert.equal(await page.getByTestId("atlas-digest").innerText(), r.actualEnd);
  assert.ok(await page.getByTestId("atlas-ground-dispatch").isDisabled());
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(
    JSON.stringify(
      {
        schema: "warpfield.atlas.joint-browser/v1",
        verified: true,
        flightDigest: r.actualEnd,
        residentFlightTicks: events[1].tick - events[0].tick,
        linkedGroundCalls: calls.length,
        verifiedArrivalAfterReload: true,
        duplicateDispatchDisabled: true,
        errors,
        consoleErrors,
        gpu,
        nativeGpuRequested: nativeGpu,
        browserSandboxRequested: true,
        qualitySwitchAndResize: true,
        checkpointSchema: firstManifest.root.schema,
        reusedFlightAndBoundaryParts: 3,
        newGroundParts: 3,
        competingWriterRejected: true,
        qualification:
          "Actual sandbox-requested desktop Chromium with reported scene WebGL backend; local journal replay, not joint continuous collision or GPU frame-time qualification.",
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
