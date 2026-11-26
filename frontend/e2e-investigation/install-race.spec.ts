import { expect, test, type Page } from "@playwright/test";

import { loginViaUi, logoutViaUi } from "../e2e/helpers/auth";
import { seededUsers } from "../e2e/helpers/fixtures";

/**
 * Install-race edge coverage for the AuthContext initial-download watchdog
 * (pendingInstallRef / installInFlightRef / installSeqRef epoch logic).
 *
 * Isolated investigation board: never part of the main e2e board.
 * Run with:
 *   PLAYWRIGHT_PROD=1 npx playwright test --config=playwright.investigation.config.ts
 */

const DB_NAME = "noor_alhuda_local";

/** Object-store row counts from the encrypted local DB (structure only). */
async function localStoreCounts(page: Page) {
  return page.evaluate(async (dbName) => {
    const req = indexedDB.open(dbName);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const counts: Record<string, number> = {};
    for (const name of Array.from(db.objectStoreNames)) {
      counts[name] = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(name, "readonly");
        const q = tx.objectStore(name).count();
        q.onsuccess = () => resolve(q.result as number);
        q.onerror = () => reject(q.error);
      });
    }
    db.close();
    return counts;
  }, DB_NAME);
}

/** The Dexie `auth` store's `current` row: cleartext session identity. */
async function currentAuthRow(page: Page) {
  return page.evaluate(async (dbName) => {
    const req = indexedDB.open(dbName);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const row = await new Promise<Record<string, unknown> | null>(
      (resolve, reject) => {
        const tx = db.transaction("auth", "readonly");
        const q = tx.objectStore("auth").get("current");
        q.onsuccess = () => resolve((q.result as Record<string, unknown>) ?? null);
        q.onerror = () => reject(q.error);
      },
    );
    db.close();
    return row;
  }, DB_NAME).catch(() => null); // navigation mid-evaluate destroys the context
}

function domainRowTotal(counts: Record<string, number>) {
  return Object.entries(counts)
    .filter(([name]) => !name.startsWith("_"))
    .reduce((sum, [, n]) => sum + n, 0);
}

async function dbKey(page: Page) {
  return page
    .evaluate(() => sessionStorage.getItem("_dbk"))
    .catch(() => null); // navigation mid-evaluate destroys the context
}

test.describe("install watchdog edge cases", () => {
  test.setTimeout(240_000);

  test("account switch on the same page replaces key material and local stored state", async ({
    page,
  }) => {
    // First account: teacher, full initial download.
    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 90_000,
    });
    // Poll for the key: a watchdog re-kick briefly clears _dbk while the
    // session is re-initialized, so a one-shot read can land in that window.
    await expect
      .poll(() => dbKey(page), { timeout: 30_000 })
      .not.toBeNull();
    const teacherKey = await dbKey(page);
    expect(teacherKey).toBeTruthy();
    const teacherCounts = await localStoreCounts(page);
    expect(domainRowTotal(teacherCounts)).toBeGreaterThan(0);

    // Logout must clear the session key.
    await logoutViaUi(page);
    await expect
      .poll(() => dbKey(page), { timeout: 10_000 })
      .toBeNull();

    // Second account on the SAME page (no reload): student. The new epoch's
    // install must complete and the new key must not be the teacher's.
    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/);
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 90_000,
    });
    await expect
      .poll(() => dbKey(page), { timeout: 30_000 })
      .not.toBeNull();
    const studentKey = await dbKey(page);
    expect(studentKey).toBeTruthy();
    expect(studentKey).not.toBe(teacherKey);

    // Stored-state assertion: the local DB still has rows after the switch
    // (the new epoch's install populated it; a discarded stale completion
    // would leave it locked or empty).
    const studentCounts = await localStoreCounts(page);
    expect(domainRowTotal(studentCounts)).toBeGreaterThan(0);

    // Decisive stored-state assertion: the Dexie `auth` row identifies the
    // NEW session, not the superseded teacher session. Poll: the badge can
    // appear before the install writes the auth row.
    await expect
      .poll(
        async () => (await currentAuthRow(page))?.user_national_id,
        { timeout: 30_000 },
      )
      .toBe(seededUsers.student.phone);
    const authRow = await currentAuthRow(page);
    expect(authRow?.user_role).toBe("student");
  });

  test("logout during in-flight install: no session resurrection (epoch guard)", async ({
    page,
  }) => {
    const consoleLines: string[] = [];
    page.on("console", (msg) => consoleLines.push(msg.text()));

    // Fresh teacher login: initializeOrUnlockSession runs locally (crypto +
    // IndexedDB), so it cannot be stalled via routing. Logout as fast as the
    // UI allows and try to land it inside the install window.
    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL(/\/$/);
    await logoutViaUi(page);

    // Hard invariants regardless of where the logout landed: the session is
    // gone, the key is cleared, and no late install completion resurrects it.
    await expect(page).toHaveURL(/\/login/);
    await expect
      .poll(() => dbKey(page), { timeout: 15_000 })
      .toBeNull();
    await page.waitForTimeout(5_000); // let any late install completion settle
    expect(await dbKey(page)).toBeNull();
    await expect(page).toHaveURL(/\/login/);

    // A subsequent login must work cleanly and own the session.
    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/);
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 90_000,
    });
    const authRow = await currentAuthRow(page);
    expect(authRow?.user_national_id).toBe(seededUsers.student.phone);
    expect(authRow?.user_role).toBe("student");

    // Soft evidence: whether the logout actually landed inside the install
    // window and the epoch guard fired. Absence means the install completed
    // before logout (timing), not that the guard is broken.
    const guardFired = consoleLines.some((l) =>
      l.includes("discarding stale DB install result"),
    );
    console.log(`[install-race] epoch guard dynamically exercised: ${guardFired}`);
  });

  test("readiness probe: the sync badge must never show while the DB key is absent", async ({
    page,
  }) => {
    // The 04:52 board run showed one transient: badge visible with _dbk null
    // (single observation, artifacts lost). This probe samples both signals
    // every 100ms from login to stable-synced and fails with the recorded
    // timeline if a badge-without-key window exists. If none appears, the
    // transient is recorded as non-reproduced, not explained.
    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL(/\/$/);

    type Sample = { t: number; badge: boolean; key: boolean };
    const samples: Sample[] = [];
    const t0 = Date.now();
    const badge = page.getByRole("button", { name: "متزامن" });
    for (;;) {
      const [badgeVisible, key] = await Promise.all([
        badge.isVisible().catch(() => false),
        dbKey(page),
      ]);
      samples.push({ t: Date.now() - t0, badge: badgeVisible, key: key !== null });
      const last = samples[samples.length - 1];
      if (last.badge && last.key) {
        // Require 3 consecutive stable samples before accepting.
        const tail = samples.slice(-3);
        if (tail.length === 3 && tail.every((s) => s.badge && s.key)) break;
      }
      if (Date.now() - t0 > 120_000) break;
      await page.waitForTimeout(100);
    }

    const windows = samples.filter((s) => s.badge && !s.key);
    if (windows.length > 0) {
      console.log(
        "[readiness-probe] badge-without-key samples:",
        JSON.stringify(windows),
      );
    }
    expect(
      windows.length,
      `badge visible without session key at ${windows.length} sample(s)`,
    ).toBe(0);
    expect(samples[samples.length - 1]?.badge).toBe(true);
  });

  test("epoch guard: logout mid-install kills the context (guard unreachable via navigation)", async ({
    page,
  }) => {
    const consoleLines: string[] = [];
    page.on("console", (msg) => consoleLines.push(msg.text()));

    // Test-side instrumentation only: stretch every WebCrypto derive call by
    // 1.2s so initializeOrUnlockSession stays in flight long enough for the
    // logout to land inside it. Wraps the SubtleCrypto PROTOTYPE (instance
    // assignment silently no-ops) and counts calls so the test can prove the
    // instrumentation actually engaged. No app code is modified.
    await page.addInitScript(() => {
      const proto = Object.getPrototypeOf(crypto.subtle) as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      (window as unknown as Record<string, number>).__deriveCalls = 0;
      for (const name of ["deriveBits", "deriveKey"]) {
        const orig = proto[name];
        proto[name] = async function (this: unknown, ...args: unknown[]) {
          (window as unknown as Record<string, number>).__deriveCalls += 1;
          await new Promise((r) => setTimeout(r, 1_200));
          return orig.apply(this, args);
        };
      }
    });

    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL(/\/$/);
    await logoutViaUi(page); // should land inside the stretched install

    // Proof the stretch actually engaged during this session.
    const deriveCalls = await page
      .evaluate(() => (window as unknown as Record<string, number>).__deriveCalls)
      .catch(() => 0);
    console.log(`[install-race] derive calls observed: ${deriveCalls}`);

    await expect(page).toHaveURL(/\/login/);
    await expect.poll(() => dbKey(page), { timeout: 15_000 }).toBeNull();
    await page.waitForTimeout(8_000); // let the stretched install complete late
    expect(await dbKey(page)).toBeNull();
    await expect(page).toHaveURL(/\/login/);

    // Finding (trace-verified): logout performs a FULL navigation, which
    // destroys the JS context hosting the in-flight install. The install
    // promise dies with the page (trace shows "Starting DB install" with no
    // completion), so the installSeqRef discard guard cannot fire on this
    // path and does not need to: the browser itself discards the late work.
    // The guard's reachable window is same-page re-kick / same-page account
    // switch without navigation; that dynamic coverage remains a labeled gap.
    const guardFired = consoleLines.some((l) =>
      l.includes("discarding stale DB install result"),
    );
    const installStarted = consoleLines.some((l) =>
      l.includes("Starting DB install"),
    );
    const installCompleted = consoleLines.some((l) =>
      /\[AuthContext\] DB install: /.test(l),
    );
    console.log(
      `[install-race] installStarted=${installStarted} installCompleted=${installCompleted} guardFired=${guardFired}`,
    );
    expect(installStarted).toBe(true);
    expect(guardFired).toBe(false); // unreachable on a full-navigation logout

    // Session still usable afterwards.
    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/);
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 90_000,
    });
    await expect
      .poll(
        async () => (await currentAuthRow(page))?.user_national_id,
        { timeout: 30_000 },
      )
      .toBe(seededUsers.student.phone);
  });

  test("stall watchdog self-healing: aborted download is re-armed and completes", async ({
    page,
  }) => {
    const consoleLines: string[] = [];
    page.on("console", (msg) => consoleLines.push(msg.text()));

    let pullAttempts = 0;
    let releaseStall: () => void = () => {};
    await page.route("**/api/sync/pull/", async (route) => {
      pullAttempts += 1;
      if (pullAttempts === 1) {
        // Stall attempt 1 until the watchdog has re-kicked (attempt >= 2).
        await new Promise<void>((resolve) => {
          releaseStall = resolve;
        });
      }
      try {
        await route.continue();
      } catch {
        // The page may have aborted the superseded request; that abort is
        // part of the scenario under test, not a test failure.
      }
    });

    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL(/\/$/);

    // Wait until the install watchdog has re-kicked a superseded attempt.
    await expect
      .poll(() => pullAttempts, { timeout: 120_000, intervals: [1_000] })
      .toBeGreaterThanOrEqual(2);

    // Release the superseded attempt. Its fetch was already aborted by the
    // stall watchdog (download.ts calls controller.abort()), so no late
    // payload can be applied from it; only the re-armed attempt can land data.
    releaseStall();
    await page.unroute("**/api/sync/pull/");

    // The surviving epoch completes: sync reaches متزامن without a reload.
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 120_000,
    });
    expect(await dbKey(page)).toBeTruthy();

    // Stored state is populated exactly by the surviving epoch.
    const counts = await localStoreCounts(page);
    expect(domainRowTotal(counts)).toBeGreaterThan(0);

    // Evidence that the watchdog path (not a plain retry) healed it: the
    // stall watchdog fired and aborted, and AuthContext re-armed the download.
    expect(consoleLines.some((l) => l.includes("watchdog fired"))).toBe(true);
    expect(
      consoleLines.some(
        (l) =>
          l.includes("install watchdog") ||
          l.includes("re-arming a download"),
      ),
    ).toBe(true);
  });
});
