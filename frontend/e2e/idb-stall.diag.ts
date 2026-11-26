import { expect, test } from "@playwright/test";

import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

/**
 * Behavioral evidence for the suspected IndexedDB-open stall (tr6 finding):
 * artificially delay EVERY event of the real indexedDB.open by 20s, then
 * log in cold and record what the user sees and whether the app recovers
 * once the open completes. This does not reproduce the race itself; it
 * shows the app's behavior IF an open stalls, i.e. the blast radius.
 */
test("behavior during a stalled IndexedDB open", async ({ page }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const stamp = (m: string) =>
    console.log(`[stall ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  page.on("console", (msg) => stamp(`[console] ${msg.text()}`));
  page.on("pageerror", (err) => stamp(`[pageerror] ${err.message}`));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) stamp(`[nav] ${frame.url()}`);
  });

  await page.addInitScript(() => {
    const DELAY = 20_000;
    const orig = indexedDB.open.bind(indexedDB);
    indexedDB.open = ((name: string, version?: number) => {
      const req = orig(name, version);
      const origAdd = req.addEventListener.bind(req);
      req.addEventListener = ((ev: string, fn: EventListener, opts?: unknown) =>
        origAdd(ev, (e: Event) => setTimeout(() => fn(e), DELAY), opts as never)) as never;
      for (const prop of ["onsuccess", "onerror", "onblocked", "onupgradeneeded"] as const) {
        let handler: ((e: Event) => void) | null = null;
        Object.defineProperty(req, prop, {
          get: () => handler,
          set: (fn) => {
            handler = fn ? (e: Event) => setTimeout(() => fn(e), DELAY) : null;
          },
          configurable: true,
        });
      }
      return req;
    }) as typeof indexedDB.open;
  });

  seedE2E();
  await page.goto("/login");
  await page.getByLabel("رقم الهوية").fill(seededUsers.admin.phone);
  await page.getByLabel("كلمة المرور").fill(seededUsers.admin.password);
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  stamp("login submitted");

  // What does the user see while the open is stalled? (t ≈ 25s, mid-stall)
  await page.waitForTimeout(25_000);
  await page.screenshot({ path: "/downloads/idb-stall-midstate.png" });
  const urlMid = page.url();
  const bodyMid = (await page.locator("body").innerText()).slice(0, 300);
  stamp(`MID-STALL url=${urlMid} body=${JSON.stringify(bodyMid)}`);

  // Recovery once the delayed open fires (success at ~20s+work)?
  const reached = await page
    .waitForURL("/", { timeout: 90_000 })
    .then(() => true)
    .catch(() => false);
  stamp(`RECOVERY reachedDashboard=${reached} at ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (reached) {
    await page.screenshot({ path: "/downloads/idb-stall-recovered.png" });
  }
  expect(reached).toBe(true);
});
