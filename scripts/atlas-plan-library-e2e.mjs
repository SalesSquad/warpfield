import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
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
  const digest = await page.getByTestId("atlas-digest").innerText();
  const preview = () =>
    page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  const save = () =>
    page.getByRole("button", { name: "Save preview itinerary", exact: true }).click();
  await preview();
  await page.getByTestId("atlas-preview").waitFor();
  await save();
  await page.getByRole("button", { name: "Remove berries-2", exact: true }).click();
  await preview();
  await page.getByTestId("atlas-preview").waitFor();
  await save();
  await page.getByRole("button", { name: "Reopen saved itinerary 2", exact: true }).waitFor();
  const persisted = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((k) => k.startsWith("warpfield.atlas.plans.v1."));
    return { key: k, document: JSON.parse(localStorage.getItem(k)) };
  });
  assert.equal(persisted.document.plans.length, 2);
  assert.deepEqual(Object.keys(persisted.document).sort(), ["packageId", "plans", "schema"]);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  await page.getByRole("button", { name: "Reopen saved itinerary 1", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 0);
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  await preview();
  await page.getByTestId("atlas-preview").waitFor();
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 1);
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  await page.getByRole("button", { name: "Forget saved itinerary 1", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "Reopen saved itinerary 2", exact: true }).count(),
    0,
  );
  await page.evaluate(
    ({ key, document }) =>
      localStorage.setItem(key, JSON.stringify({ ...document, approved: true })),
    persisted,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("atlas-ready").waitFor({ timeout: 90000 });
  assert.equal(
    await page.getByRole("button", { name: "Reopen saved itinerary 1", exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole("button", { name: "Confirm flight", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Clear saved itineraries", exact: true }).click();
  assert.equal(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).plans.length, persisted.key),
    0,
  );
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      persistedPlans: 2,
      reloaded: true,
      freshApprovalRequired: true,
      malformedStorageRejected: true,
      cleared: true,
      flightDigest: digest,
      pageErrors: errors,
    }),
  );
} finally {
  await browser.close();
}
