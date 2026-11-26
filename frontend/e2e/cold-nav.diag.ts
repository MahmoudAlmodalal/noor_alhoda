import { expect, test } from "@playwright/test";

import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

/**
 * Diagnostic for the _shots cold-start intermittence: after a cold first
 * load + UI login, the post-login navigation sometimes never dispatches a
 * request and the dashboard never renders. This spec logs, with timestamps:
 *  - every navigation + API request (browser-side ground truth)
 *  - all app console lines ([AuthContext]/[auth] install timing)
 *  - page errors
 *  - a main-thread stall probe (max setInterval gap)
 * Generous timeouts so a >60s hang is observed, not cut off at the suite
 * timeout that masked the signature.
 */
test("cold login navigation timing", async ({ page }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const stamp = (m: string) => {
    console.log(`[diag ${((Date.now() - t0) / 1000).toFixed(2)}s] ${m}`);
  };
  page.on("console", (msg) => stamp(`[console:${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) => stamp(`[pageerror] ${err.message}`));
  page.on("requestfailed", (req) =>
    stamp(`[requestfailed] ${req.method()} ${req.url()} ${req.failure()?.errorText}`)
  );
  page.on("request", (req) => {
    if (req.isNavigationRequest() || req.url().includes("/api/") || req.url().includes("_next/data") || req.headers()["rsc"]) {
      stamp(`[req] ${req.method()} ${req.url()} nav=${req.isNavigationRequest()}`);
    }
  });

  // Wrap indexedDB.open BEFORE any app script runs: record every lifecycle
  // event for the real local DB so a hang shows exactly which callback
  // never fires (blocked vs upgradeneeded-stall vs silent-open).
  await page.addInitScript(() => {
    const w = window as unknown as { __idbEvents: string[] };
    w.__idbEvents = [];
    const orig = indexedDB.open.bind(indexedDB);
    indexedDB.open = ((name: string, version?: number) => {
      const t0 = performance.now();
      const req = orig(name, version);
      const mark = (ev: string) =>
        w.__idbEvents.push(`${ev} ${name} v${version ?? "-"} @${t0.toFixed(0)}ms`);
      req.addEventListener("blocked", () => mark("BLOCKED"));
      req.addEventListener("upgradeneeded", () => mark("upgradeneeded"));
      req.addEventListener("success", () => mark("success"));
      req.addEventListener("error", () => mark("error:" + String(req.error)));
      return req;
    }) as typeof indexedDB.open;
  });
  await seedE2E();
  await page.goto("/login");
  stamp("login page loaded");
  await page.evaluate(() => {
    const w = window as unknown as { __stall: { maxGap: number; samples: number } };
    w.__stall = { maxGap: 0, samples: 0 };
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      const gap = now - last - 100;
      if (gap > w.__stall.maxGap) w.__stall.maxGap = gap;
      w.__stall.samples += 1;
      last = now;
    }, 100);
  });

  const creds = seededUsers.admin;
  await page.getByLabel("رقم الهوية").fill(creds.phone);
  await page.getByLabel("كلمة المرور").fill(creds.password);
  const tClick = Date.now();
  stamp("login submitted");
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();

  await expect(page).toHaveURL(/\/$/, { timeout: 120_000 });
  stamp(`URL -> dashboard after ${((Date.now() - tClick) / 1000).toFixed(2)}s`);
  await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible({ timeout: 30_000 });
  stamp(`dashboard text visible after ${((Date.now() - tClick) / 1000).toFixed(2)}s`);

  const stall = await page.evaluate(
    () => (window as unknown as { __stall: { maxGap: number; samples: number } }).__stall
  );
  stamp(`stall probe: maxGap=${stall.maxGap.toFixed(0)}ms over ${stall.samples} samples`);
  const idbEvents = await page.evaluate(
    () => (window as unknown as { __idbEvents: string[] }).__idbEvents
  );
  stamp(`idb events: ${JSON.stringify(idbEvents)}`);
});
