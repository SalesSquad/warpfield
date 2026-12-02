import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18198/atlas");
const expectResidents = process.env.ATLAS_REQUIRE_RESIDENTS === "1";
const browser = await chromium.launch({
  headless: true,
  args: ["--enable-webgl", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [],
    shaderErrors = [],
    requests = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") shaderErrors.push(m.text().slice(0, 600));
  });
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  const stats = () => page.getByTestId("atlas-metrics").evaluate((e) => ({ ...e.dataset }));
  const before = await page.getByTestId("atlas-digest").innerText();
  assert.equal(before, "c2849eb362970dab");
  await page.getByLabel("Render quality", { exact: true }).selectOption("low");
  const first = await stats();
  assert.ok(
    Number(first.frames) > 0 &&
      Number(first.triangles) > 0 &&
      Number(first.instances) === 693 &&
      first.libraryDrawn === "0",
  );
  if (expectResidents)
    assert.ok(await page.getByText("18 simulated residents", { exact: false }).isVisible());
  await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  await page.getByTestId("atlas-preview").waitFor();
  assert.equal(await page.getByTestId("atlas-digest").innerText(), before);
  assert.match(await page.getByTestId("atlas-preview").innerText(), /415 ticks/);
  assert.match(await page.getByTestId("atlas-preview").innerText(), /36f3596972efa2d6/);
  await page.screenshot({
    path: process.env.ATLAS_SCREENSHOT || "/tmp/warpfield-atlas-preview.png",
  });
  await page.getByLabel("Flight playback", { exact: true }).selectOption("4");
  await page.getByRole("button", { name: "Confirm flight", exact: true }).click();
  await page.getByTestId("atlas-last-receipt").waitFor({ timeout: 120000 });
  assert.match(
    await page.getByTestId("atlas-last-receipt").innerText(),
    /Verified flight[\s\S]*3\/3 visits[\s\S]*36f3596972efa2d6/,
  );
  assert.equal(await page.getByTestId("atlas-digest").innerText(), "36f3596972efa2d6");
  const restored = await page.evaluate(() =>
    JSON.parse(
      localStorage.getItem(
        Object.keys(localStorage).find((k) => k.startsWith("warpfield.atlas.experience.v1.")),
      ),
    ),
  );
  assert.equal(restored.receipts.length, 1);
  assert.equal(restored.receipts[0].actualEnd, "36f3596972efa2d6");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  assert.equal(await page.getByTestId("atlas-digest").innerText(), "36f3596972efa2d6");
  assert.match(await page.getByTestId("atlas-last-receipt").innerText(), /Verified flight/);
  if (expectResidents) {
    await page.getByLabel("Resident", { exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: /^Call to / }).click();
    await page.getByTestId("resident-command").waitFor();
  }
  const final = await stats();
  await page.close();
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  mobile.on("pageerror", (e) => errors.push(String(e)));
  await mobile.goto(url, { waitUntil: "domcontentloaded" });
  await mobile.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  assert.equal(
    await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await mobile.getByRole("button", { name: "Preview expedition", exact: true }).click();
  await mobile.getByTestId("atlas-preview").waitFor({ timeout: 20000 });
  assert.match(await mobile.getByTestId("atlas-preview").innerText(), /415 ticks/);
  await mobile.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(shaderErrors, []);
  assert.equal(
    requests.filter((u) => /api\.x\.ai|api\.openai\.com|api\.anthropic\.com/i.test(u)).length,
    0,
  );
  console.log(
    JSON.stringify(
      {
        schema: "warpfield.atlas.browser-e2e.v1",
        verified: true,
        desktop: true,
        mobile: true,
        initial: first,
        final,
        restoredDigest: "36f3596972efa2d6",
        residentRuntimeRequired: expectResidents,
        externalModelRequests: 0,
        errors,
        shaderErrors,
        qualification:
          "Headless Chromium SwiftShader software renderer; not Apple GPU or physical iOS performance.",
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
