import { expect, test, type APIRequestContext } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { resetSyncGeneration, seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

/**
 * Sync generation reset: when the server rotates its generation UUID (the
 * documented recovery for a reset/restored server DB), the client must detect
 * the mismatch on its next pull, wipe stale local rows, and refetch — WITHOUT
 * destroying the session (encryption key / offline login) or logging the user
 * out. Client logic: src/lib/sync/pull.ts generation-mismatch branch.
 */

async function adminToken(request: APIRequestContext) {
  const credentials = seededUsers.admin;
  const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
    data: { national_id: credentials.phone, password: credentials.password },
  });
  expect(login.ok()).toBe(true);
  const { data } = await login.json();
  return data.access as string;
}

test.describe("Sync generation reset recovery", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("generation mismatch wipes and refetches local data while preserving the session", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);

    await loginViaApi(page, "teacher");
    // Banner absence = initial download AND save phases done.
    await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
      timeout: 90_000,
    });
    const keyBefore = await page.evaluate(() =>
      sessionStorage.getItem("_dbk"),
    );
    expect(keyBefore).toBeTruthy();

    // Server-side changes: rotate the generation AND rename a student, so the
    // refetch has an observable marker.
    resetSyncGeneration();
    const token = await adminToken(request);
    const rename = await request.patch(
      `${apiBaseUrl}/api/students/${seededIds.student}/`,
      {
        headers: { Authorization: `Bearer ${token}` },
        data: { full_name: "Student One Renamed" },
      },
    );
    expect(rename.ok()).toBe(true);

    // Trigger a pull through the app's own sync-now control.
    await page.getByRole("button", { name: "متزامن" }).click();
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 60_000,
    });

    // Session preserved: no logout, same key material, auth row intact.
    await expect(page).not.toHaveURL(/\/login/);
    expect(await page.evaluate(() => sessionStorage.getItem("_dbk"))).toBe(
      keyBefore,
    );

    // Refetch reached the local DB: the renamed student renders from local
    // data on the teacher's students page.
    await page.goto("/students");
    await expect(page.getByText("Student One Renamed")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("pending offline edit survives a generation reset and reaches the server", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    test.skip(
      new Date().getDay() === 5,
      "The attendance page refuses to record attendance on Fridays",
    );

    const today = new Date().toLocaleDateString("en-CA");
    const loginTeacher = async () => {
      const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
        data: {
          national_id: seededUsers.teacher.phone,
          password: seededUsers.teacher.password,
        },
      });
      const { data } = await login.json();
      return data.access as string;
    };
    const fetchRecords = async (access: string) => {
      const response = await request.get(
        `${apiBaseUrl}/api/records/?date=${today}`,
        { headers: { Authorization: `Bearer ${access}` } },
      );
      return (await response.json()).data as Array<{
        id: string;
        attendance: string;
      }>;
    };
    const before = new Map(
      (await fetchRecords(await loginTeacher())).map((r) => [
        r.id,
        r.attendance,
      ]),
    );

    await loginViaApi(page, "teacher");
    await page.goto("/attendance");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // Queue an offline edit.
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "غائب", exact: true }).click();
    await page.getByRole("button", { name: "حفظ الكل" }).click();
    await expect(
      page.getByText("حُفظ الحضور على الجهاز وينتظر المزامنة مع الخادم.", {
        exact: true,
      }),
    ).toBeVisible();

    // While the edit sits in the outbox, the server rotates its generation.
    resetSyncGeneration();

    // Reconnect: the session upgrades, the outbox must survive the
    // wipe+refetch, and the queued edit must still reach the server.
    await page.context().setOffline(false);
    await expect(page.getByText("هذه جلسة دون اتصال")).toHaveCount(0, {
      timeout: 60_000,
    });

    const access = await loginTeacher();
    await expect
      .poll(
        async () => {
          const now = await fetchRecords(access);
          const changed = now.filter(
            (r) => before.get(r.id) !== r.attendance,
          );
          return changed.map((r) => r.attendance);
        },
        { timeout: 120_000, intervals: [3_000] },
      )
      .toContain("absent");

    // Session survived the whole cycle.
    await expect(page).not.toHaveURL(/\/login/);
  });
});
