import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
const url = checkedUrl(process.argv[2] || "http://127.0.0.1:18196/");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [],
    providers = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => {
    if (/api\.x\.ai|api\.openai\.com|api\.anthropic\.com/i.test(r.url())) providers.push(r.url());
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.warpfield?.ready?.(), null, { timeout: 30000 });
  const pose = () =>
    page.evaluate(async () => (await window.warpfield.execute({ op: "pose" })).pose.authority);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Flight plan preview" });
  await panel.waitFor();
  const before = await pose();
  await page.waitForTimeout(120);
  assert.deepEqual(await pose(), before);
  await panel.getByRole("button", { name: "Preview route" }).click();
  const preview = panel.getByTestId("flight-plan-preview");
  await preview.waitFor({ timeout: 20000 });
  assert.deepEqual(await pose(), before, "neural preview must not move live authority");
  assert.ok(await preview.getByRole("img").isVisible());
  const languageText = await preview.innerText();
  assert.match(languageText, /Leg 1:/);
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await panel.getByLabel("Navigation mode").selectOption("goal");
  const start = await pose();
  await panel.getByRole("button", { name: "Preview route" }).click();
  await preview.waitFor({ timeout: 20000 });
  assert.deepEqual(await pose(), start);
  const summary = await preview.innerText(),
    match = summary.match(/Start ([0-9a-f]{16}) → end ([0-9a-f]{16})/);
  assert.ok(match);
  assert.equal(match[1], start.digest);
  await preview.getByRole("button", { name: "Confirm flight" }).click();
  await page.getByText("Flight verified", { exact: true }).waitFor({ timeout: 25000 });
  assert.ok(await page.getByText("Exact end digest " + match[2], { exact: true }).isVisible());
  assert.deepEqual(errors, []);
  assert.deepEqual(providers, []);
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await mobile.goto(url, { waitUntil: "domcontentloaded" });
  await mobile.waitForFunction(() => window.warpfield?.ready?.(), null, { timeout: 30000 });
  await mobile.getByRole("button", { name: "Plan", exact: true }).click();
  const mp = mobile.getByRole("dialog", { name: "Flight plan preview" });
  await mp.waitFor();
  assert.equal(
    await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await mp.getByLabel("Navigation mode").selectOption("goal");
  await mp.getByRole("button", { name: "Preview route" }).click();
  await mp.getByTestId("flight-plan-preview").waitFor({ timeout: 20000 });
  console.log(
    JSON.stringify(
      {
        schema: "warpfield.v6.browser-preview.v1",
        ok: true,
        desktopPreviewNonmutating: true,
        languageText,
        goalPreviewNonmutating: true,
        verifiedEndDigest: match[2],
        mobilePreview: true,
        mobileHorizontalOverflow: false,
        providerRequests: providers.length,
        pageErrors: errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
