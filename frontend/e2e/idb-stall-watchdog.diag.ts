import { expect, test } from "@playwright/test";

import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

/**
 * Worst case of the tr6 finding: db.auth.get("current") hangs LONGER than
 * the 60s DB-install watchdog. Verify the self-healing path end-to-end:
 * the user is bounced back to /login?reason=install_failed with a clear
 * message instead of being stuck on a dead dashboard forever.
 * (Read-stall variant: the DB is already open at login submit, so the
 * install's first read is the operation tr6 shows hanging.)
 */
test("a wedged DB install self-heals via the install watchdog", async ({ page }) => {
  test.setTimeout(150_000);
  const t0 = Date.now();
  const stamp = (m: string) =>
    console.log(`[wd ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  page.on("console", (msg) => stamp(`[console] ${msg.text()}`));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) stamp(`[nav] ${frame.url()}`);
  });

  await page.addInitScript(() => {
    const DELAY = 90_000; // exceeds the 60s DB_INSTALL_TIMEOUT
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

  seedE2E();
  await page.goto("/login");
  await page.getByLabel("رقم الهوية").fill(seededUsers.admin.phone);
  await page.getByLabel("كلمة المرور").fill(seededUsers.admin.password);
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  stamp("login submitted");

  // The watchdog must fire at ~60s and bounce the user to the login page
  // with the install_failed explanation — never a permanently dead screen.
  await expect(page).toHaveURL(/\/login\?reason=install_failed/, { timeout: 100_000 });
  stamp(`WATCHDOG redirect at ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await expect(page.getByText("تعذّر تجهيز الوضع المحلي. يرجى تسجيل الدخول مرة أخرى.")).toBeVisible();
  await page.screenshot({ path: "/downloads/idb-watchdog-redirect.png" });
  stamp("install_failed message visible");
});
