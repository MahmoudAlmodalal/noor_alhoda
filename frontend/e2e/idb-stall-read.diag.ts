import { test } from "@playwright/test";

import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

/**
 * tr6-faithful stall simulation: the DB is already open by login-submit
 * time (opened on login-page mount), so a hung db.auth.get("current") must
 * come from a stalled READ on the live connection, not a stalled open.
 * Delay every IDBObjectStore.get request's events by 20s and record:
 * what the user sees (spinner forever? any timeout?), and whether the app
 * recovers when the read finally completes.
 */
test("behavior during a stalled IndexedDB read at login", async ({ page }) => {
  test.setTimeout(180_000);
  const t0 = Date.now();
  const stamp = (m: string) =>
    console.log(`[readstall ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  page.on("console", (msg) => stamp(`[console] ${msg.text()}`));
  page.on("pageerror", (err) => stamp(`[pageerror] ${err.message}`));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) stamp(`[nav] ${frame.url()}`);
  });

  await page.addInitScript(() => {
    const DELAY = 20_000;
    const wrap = (req: IDBRequest) => {
      const origAdd = req.addEventListener.bind(req);
      req.addEventListener = ((ev: string, fn: EventListener, opts?: unknown) =>
        origAdd(ev, (e: Event) => setTimeout(() => fn(e), DELAY), opts as never)) as never;
      for (const prop of ["onsuccess", "onerror"] as const) {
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
    };
    for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype] as unknown as Array<Record<string, (...a: unknown[]) => IDBRequest>>) {
      for (const method of ["get", "getAll", "openCursor", "count"] as const) {
        const orig = proto[method];
        if (typeof orig !== "function") continue;
        proto[method] = function (this: unknown, ...args: unknown[]) {
          return wrap(orig.apply(this, args));
        };
      }
    }
  });

  seedE2E();
  await page.goto("/login");
  stamp("login page loaded (DB already opened by page mount)");
  await page.getByLabel("رقم الهوية").fill(seededUsers.admin.phone);
  await page.getByLabel("كلمة المرور").fill(seededUsers.admin.password);
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  stamp("login submitted");

  // Mid-stall observation: what does the user see at t≈12s (stall active)?
  await page.waitForTimeout(12_000);
  const urlMid = page.url();
  const bodyMid = (await page.locator("body").innerText()).slice(0, 200);
  const btnState = await page
    .getByRole("button", { name: /تسجيل الدخول|جارٍ/ })
    .first()
    .innerText()
    .catch(() => "n/a");
  stamp(`MID-STALL url=${urlMid} button=${JSON.stringify(btnState)} body=${JSON.stringify(bodyMid)}`);
  await page.screenshot({ path: "/downloads/idb-readstall-midstate.png" });

  // After the delayed read fires (~20s+), does login complete and navigate?
  const reached = await page
    .waitForURL("/", { timeout: 60_000 })
    .then(() => true)
    .catch(() => false);
  stamp(`RECOVERY reachedDashboard=${reached} at ${((Date.now() - t0) / 1000).toFixed(1)}s`);
});
