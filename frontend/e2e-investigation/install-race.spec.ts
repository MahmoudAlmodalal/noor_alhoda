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
  }, DB_NAME);
}

function domainRowTotal(counts: Record<string, number>) {
  return Object.entries(counts)
    .filter(([name]) => !name.startsWith("_"))
    .reduce((sum, [, n]) => sum + n, 0);
}

async function dbKey(page: Page) {
  return page.evaluate(() => sessionStorage.getItem("_dbk"));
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
    const studentKey = await dbKey(page);
    expect(studentKey).toBeTruthy();
    expect(studentKey).not.toBe(teacherKey);

    // Stored-state assertion: the local DB still has rows after the switch
    // (the new epoch's install populated it; a discarded stale completion
    // would leave it locked or empty).
    const studentCounts = await localStoreCounts(page);
    expect(domainRowTotal(studentCounts)).toBeGreaterThan(0);

    // Decisive stored-state assertion: the Dexie `auth` row identifies the
    // NEW session, not the superseded teacher session.
    const authRow = await currentAuthRow(page);
    expect(authRow?.user_national_id).toBe(seededUsers.student.phone);
    expect(authRow?.user_role).toBe("student");
  });

  test("stall watchdog re-kick: late completion from a superseded attempt is discarded", async ({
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

    // Now let the superseded first attempt complete LATE, on the same page,
    // while the re-kicked attempt is in flight. The epoch guard must discard it.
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

    // Evidence that the watchdog path (not a plain retry) healed it.
    expect(
      consoleLines.some(
        (l) =>
          l.includes("install watchdog") || l.includes("watchdog fired"),
      ),
    ).toBe(true);
  });
});
