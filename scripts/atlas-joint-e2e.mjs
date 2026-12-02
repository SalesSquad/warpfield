import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18207/atlas");
const browser = await chromium.launch({
  headless: true,
  args: ["--enable-webgl", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  const store = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) =>
        k.startsWith("warpfield.atlas.experience.v1."),
      );
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    });
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  await page.getByTestId("atlas-preview").waitFor();
  await page.getByLabel("Flight playback", { exact: true }).selectOption("4");
  await page.getByRole("button", { name: "Confirm flight", exact: true }).click();
  await page.getByTestId("atlas-last-receipt").waitFor({ timeout: 120000 });
  const first = await store(),
    r = first.receipts[0],
    events = first.residentTimeline.events;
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
        qualification:
          "Actual desktop Chromium with SwiftShader; local journal replay, not joint continuous collision or physical GPU qualification.",
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
