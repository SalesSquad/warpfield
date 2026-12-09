import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { readAtlasCheckpoint } from "./atlas-checkpoint-reader.mjs";

const url = checkedUrl(process.argv[2] || "http://127.0.0.1:19297/atlas");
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
  await page.getByRole("button", { name: "Preview expedition", exact: true }).click();
  await page.getByTestId("atlas-preview").waitFor();
  const button = page.getByTestId("atlas-survey-forecast");
  const extended = process.env.ATLAS_EXTENDED_SURVEY === "1";
  if (extended) await page.getByLabel("Include 12-second dispatch delay").check();
  assert.ok(await button.isEnabled());
  await button.click();
  const result = page.getByTestId("atlas-survey-forecast-result");
  await result.waitFor({ timeout: 35000 });
  const text = await result.innerText();
  for (const label of [
    "Dispatch immediately",
    "Wait 4 s",
    "Wait 8 s",
    "exact state boundaries compared",
    "shared waiting ticks reused",
  ])
    assert.ok(text.includes(label), text);
  if (extended) {
    assert.ok(text.includes("Wait 12 s"), text);
    assert.ok(text.includes("360 shared waiting ticks reused"), text);
  }
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  assert.equal(await page.getByTestId("resident-command").count(), 0);
  const memoryTrials = [];
  if (process.env.ATLAS_SURVEY_MEMORY === "1") {
    assert.ok(!extended, "start with three alternatives");
    const captured = text.match(/Captured tick (\d+)/)?.[1];
    assert.ok(captured);
    for (const [label, reused, fresh] of [
      ["Wait 12 s", 3, null],
      ["Dispatch immediately", 3, 0],
      ["Wait 12 s", 4, 0],
    ]) {
      await page.getByTestId("atlas-survey-recompare").click();
      await page.waitForFunction(
        ({ label, reused, fresh }) => {
          const text =
            document.querySelector('[data-testid="atlas-survey-forecast-result"]')?.textContent ??
            "";
          return (
            text.includes(label) &&
            text.includes(reused + " previously verified alternatives") &&
            (fresh === null || text.includes(fresh + " fresh comparisons")) &&
            (label === "Wait 12 s" || !text.includes("Wait 12 s"))
          );
        },
        { label, reused, fresh },
        { timeout: 35000 },
      );
      const detail = await result.innerText();
      assert.equal(detail.match(/Captured tick (\d+)/)?.[1], captured);
      memoryTrials.push(detail);
    }
    assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
    assert.equal(await page.getByTestId("resident-command").count(), 0);
  }
  // Same worker must still support the previously existing resident feature.
  await page.getByLabel("Resident", { exact: true }).selectOption({ index: 1 });
  await page.getByTestId("atlas-resident-forecast").click();
  const individual = page.getByTestId("atlas-forecast-result");
  await individual.waitFor({ timeout: 20000 });
  assert.ok((await individual.innerText()).includes("Exact replay verified"));
  const kernelTrials = [];
  if (process.env.ATLAS_TUNE_KERNELS === "1") {
    assert.ok(!(await individual.innerText()).includes("comparing compute kernels"));
    const tuning = page.getByLabel("Tune compute kernels (extra comparison work)");
    await tuning.check();
    for (let i = 0; i < 5; i++) {
      await page.getByTestId("atlas-resident-forecast").click();
      await individual.waitFor({ timeout: 20000 });
      const detail = await individual.innerText();
      assert.ok(detail.includes("Exact replay verified"), detail);
      assert.ok(
        /comparing compute kernels|measured kernel selected|existing kernel retained/.test(detail),
        detail,
      );
      if (i >= 3) assert.ok(!detail.includes("comparing compute kernels"), detail);
      kernelTrials.push(detail);
      await page.waitForTimeout(300);
    }
    await tuning.uncheck();
    await page.getByTestId("atlas-resident-forecast").click();
    await individual.waitFor({ timeout: 20000 });
    assert.ok((await individual.innerText()).includes("Exact replay verified"));
    assert.ok(
      !/comparing compute kernels|measured kernel selected|existing kernel retained/.test(
        await individual.innerText(),
      ),
    );
  }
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
  assert.equal(await page.getByTestId("atlas-digest").innerText(), digest);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      joint: text,
      individual: await individual.innerText(),
      kernelTrials,
      memoryTrials,
      flightDigest: digest,
      liveCommands: 0,
      pageErrors: errors,
      framesContinued: true,
      browser: browser.version(),
    }),
  );
} finally {
  await browser.close();
}
