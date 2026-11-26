import { expect, test } from "@playwright/test";

import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

/**
 * Recovery-path gap check: the first install wedges PERMANENTLY (reads
 * issued in the first 55s never resolve). The 60s watchdog should redirect
 * to /login?reason=install_failed. A RE-LOGIN then issues fresh reads
 * (unwrapped) — but installDbInBackground first awaits the previous,
 * permanently-wedged install promise BEFORE arming its own watchdog.
 * If the retry hangs silently, that's a real recovery bug.
 */
test("re-login after an install watchdog redirect recovers", async ({ page }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const stamp = (m: string) =>
    console.log(`[retry ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  page.on("console", (msg) => stamp(`[console] ${msg.text()}`));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) stamp(`[nav] ${frame.url()}`);
  });

  await page.addInitScript(() => {
    // Stall reads only in the FIRST realm (before the watchdog's full
    // reload). sessionStorage survives the reload, so the retry realm
    // runs with healthy IndexedDB.
    if (sessionStorage.getItem("__stall_realm_done")) return;
    sessionStorage.setItem("__stall_realm_done", "1");
    const pageStart = Date.now();
    const wrap = (req: IDBRequest) => {
      if (Date.now() - pageStart > 55_000) return req; // later reads behave
      const origAdd = req.addEventListener.bind(req);
      req.addEventListener = (() => undefined) as never; // never fires
      for (const prop of ["onsuccess", "onerror"] as const) {
        Object.defineProperty(req, prop, {
          get: () => null,
          set: () => undefined,
          configurable: true,
        });
      }
      return req;
    };
    for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype] as unknown as Array<
      Record<string, (...a: unknown[]) => IDBRequest>
    >) {
      for (const method of ["get", "getAll", "openCursor", "count"] as const) {
        const orig = proto[method];
        if (typeof orig !== "function") continue;
        proto[method] = function (this: unknown, ...args: unknown[]) {
          return wrap(orig.apply(this, args));
        };
      }
    }
  });

  const login = async () => {
    await page.getByLabel("رقم الهوية").fill(seededUsers.admin.phone);
    await page.getByLabel("كلمة المرور").fill(seededUsers.admin.password);
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  };

  seedE2E();
  await page.goto("/login");
  await login();
  stamp("first login submitted (reads wedged)");

  await expect(page).toHaveURL(/\/login\?reason=install_failed/, { timeout: 100_000 });
  stamp("watchdog redirect happened");

  // Retry with healthy reads. The retry must reach a working dashboard —
  // a silent hang here means the wedged prev-install await blocks recovery.
  await login();
  stamp("retry login submitted");

  const reached = await page
    .waitForURL(/^(?!.*login).*/, { timeout: 45_000 })
    .then(() => true)
    .catch(() => false);
  stamp(`retry navigated=${reached} url=${page.url()}`);

  const unlocked = await expect
    .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem("_dbk"))), {
      timeout: 45_000,
    })
    .toBe(true)
    .then(() => true)
    .catch(() => false);
  stamp(`retry dbUnlocked=${unlocked} at ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await page.screenshot({ path: "/downloads/idb-retry-outcome.png" });

  expect(reached).toBe(true);
  expect(unlocked).toBe(true);
});
