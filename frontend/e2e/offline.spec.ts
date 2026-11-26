import { expect, test, type Page } from "@playwright/test";

import { loginViaApi, loginViaUi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

async function loadControlledDashboard(page: Page) {
  await loginViaUi(page, "admin");
  await expect(page).toHaveURL("/");
  await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem("_dbk"))))
    .toBe(true);
  // `_dbk` only means the encrypted DB is unlocked; wait for the seeded
  // records to arrive before simulating a network outage.
  await expect(page.getByText("Student One").first()).toBeVisible({
    timeout: 60_000,
  });

  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
          once: true,
        });
      });
    }
  });

  // The first page load necessarily downloads Next chunks before the SW can
  // control the document. Reload once while online so those chunks enter the
  // runtime cache; a later offline reload then exercises the real cold-start
  // behavior rather than a missing development asset.
  await page.reload();
  await expect(page.getByText("Student One").first()).toBeVisible({
    timeout: 60_000,
  });
}

test.describe("Offline service worker fallback", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("keeps the dashboard shell and shows the offline banner after reload", async ({
    page,
  }) => {
    await loadControlledDashboard(page);

    await page.context().setOffline(true);
    await page.reload();

    await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole("status")).toContainText("أنت تعمل دون اتصال", {
      timeout: 30_000,
    });
  });

  test("renders HTML fallback instead of raw Offline for an uncached route", async ({
    page,
  }) => {
    await loadControlledDashboard(page);

    await page.evaluate(async () => {
      await Promise.all((await caches.keys()).map((cacheName) => caches.delete(cacheName)));
    });
    await page.context().setOffline(true);

    const response = await page.goto("/route-that-is-not-cached");

    expect(response?.status()).toBe(503);
    await expect(page.locator("h1")).toHaveText("لا يوجد اتصال بالإنترنت");
    expect(await page.locator("body").innerText()).not.toContain("Offline");
  });

  test("keeps normal online navigation working", async ({ page }) => {
    await loadControlledDashboard(page);

    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByRole("status")).toContainText("أنت تعمل دون اتصال", {
      timeout: 30_000,
    });

    await page.context().setOffline(false);
    await page.goto("/students");
    await expect(page.getByText("Student One")).toBeVisible();
  });

  test("offline reload upgrades to an online session and flushes pending edits", async ({
    page,
    request,
  }) => {
    const title = `اختبار إعادة التحميل ${Date.now()}`;
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    // Wait for the initial background download to finish so the student
    // search below reads a fully populated local database.
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    await page.context().setOffline(true);
    await page.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await dialog.getByRole("button", { name: "Student One", exact: true }).click();
    await dialog.locator('input[placeholder="مثال: اختبار شهري"]').fill(title);
    await dialog.getByRole("button", { name: "جدولة", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText("حُفظ التعديل على الجهاز وينتظر المزامنة مع الخادم.", {
        exact: true,
      })
    ).toBeVisible();

    // Hard reload while offline: the app reboots as an offline-verified
    // session (isOfflineSession=true). This is the path that previously
    // stranded pending edits forever after reconnection.
    await page.reload();
    await expect(page.getByRole("status").first()).toContainText("دون اتصال", {
      timeout: 30_000,
    });

    await page.context().setOffline(false);
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });
    // The session must upgrade back to an online-verified one: the
    // offline-session banner has to clear, not linger after reconnection.
    await expect(page.getByText("هذه جلسة دون اتصال")).toHaveCount(0, {
      timeout: 30_000,
    });

    const credentials = seededUsers.teacher;
    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: { national_id: credentials.phone, password: credentials.password },
    });
    const { data } = await login.json();
    const response = await request.get(
      `${apiBaseUrl}/api/evaluations/?student_id=${seededIds.student}`,
      { headers: { Authorization: `Bearer ${data.access}` } }
    );
    const records = (await response.json()).data as Array<{ title: string }>;
    expect(records.filter((r) => r.title === title)).toHaveLength(1);
  });

  test("initial download error banner retries and completes", async ({
    page,
    context,
  }) => {
    // Break the initial download deterministically, then repair it and use
    // the banner's own retry button.
    await context.route("**/api/sync/pull**", (route) => route.abort());
    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL("/");
    await expect
      .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem("_dbk"))), {
        timeout: 30_000,
      })
      .toBe(true);

    await expect(
      page.getByRole("button", { name: "إعادة المحاولة", exact: true })
    ).toBeVisible({ timeout: 60_000 });

    await context.unroute("**/api/sync/pull**");
    await page.getByRole("button", { name: "إعادة المحاولة", exact: true }).click();

    // The download resumes and finishes: banner clears and data arrives.
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });
    await page.goto("/evaluations");
    await page.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await expect(
      dialog.getByRole("button", { name: "Student One", exact: true })
    ).toBeVisible({ timeout: 30_000 });
  });

  test("offline login upgrades to an online session after reconnection", async ({
    page,
    context,
    request,
  }) => {
    const title = `اختبار جلسة محلية ${Date.now()}`;
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // Second tab, logged in while offline against the cached auth row:
    // deterministically an offline-verified session (isOfflineSession=true).
    const page2 = await context.newPage();
    await page2.goto("/login");
    await context.setOffline(true);
    await page2.getByLabel("رقم الهوية").fill(seededUsers.teacher.phone);
    await page2.getByLabel("كلمة المرور").fill(seededUsers.teacher.password);
    await page2.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(page2).toHaveURL("/", { timeout: 30_000 });
    await expect(page2.getByText("أنت تعمل دون اتصال بالإنترنت")).toBeVisible({
      timeout: 30_000,
    });

    // Queue an edit while offline.
    await page2.goto("/evaluations");
    await page2.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page2.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await dialog.getByRole("button", { name: "Student One", exact: true }).click();
    await dialog.locator('input[placeholder="مثال: اختبار شهري"]').fill(title);
    await dialog.getByRole("button", { name: "جدولة", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Only the offline session's tab matters from here on.
    await page.close();

    await context.setOffline(false);
    await expect(
      page2.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });
    // The session must upgrade back to an online-verified one: the
    // offline-session banner has to clear, not linger after reconnection.
    await expect(page2.getByText("هذه جلسة دون اتصال")).toHaveCount(0, {
      timeout: 30_000,
    });

    const credentials = seededUsers.teacher;
    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: { national_id: credentials.phone, password: credentials.password },
    });
    const { data } = await login.json();
    const response = await request.get(
      `${apiBaseUrl}/api/evaluations/?student_id=${seededIds.student}`,
      { headers: { Authorization: `Bearer ${data.access}` } }
    );
    const records = (await response.json()).data as Array<{ title: string }>;
    expect(records.filter((r) => r.title === title)).toHaveLength(1);
  });

  test("offline attendance save queues and reaches the server after reconnection", async ({
    page,
    request,
  }) => {
    test.skip(
      new Date().getDay() === 5,
      "The attendance page refuses to record attendance on Fridays"
    );

    const today = new Date().toLocaleDateString("en-CA");
    const credentials = seededUsers.teacher;
    const loginTeacher = async () => {
      const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
        data: { national_id: credentials.phone, password: credentials.password },
      });
      const { data } = await login.json();
      return data.access as string;
    };
    const fetchRecords = async (access: string) => {
      const response = await request.get(`${apiBaseUrl}/api/records/?date=${today}`, {
        headers: { Authorization: `Bearer ${access}` },
      });
      return (await response.json()).data as Array<{
        id: string;
        attendance: string;
      }>;
    };

    // Snapshot today's records so the assertion below is tied to what THIS
    // test wrote, even on repeated same-day runs.
    const before = new Map(
      (await fetchRecords(await loginTeacher())).map((r) => [r.id, r.attendance])
    );

    await loginViaApi(page, "teacher");
    await page.goto("/attendance");
    // Wait for the initial background download so the student list is fully
    // populated locally before the network outage.
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    await page.context().setOffline(true);
    await page.getByRole("button", { name: "غائب", exact: true }).click();
    await page.getByRole("button", { name: "حفظ الكل" }).click();
    await expect(
      page.getByText("حُفظ الحضور على الجهاز وينتظر المزامنة مع الخادم.", {
        exact: true,
      })
    ).toBeVisible();

    // The queued mutation must survive a hard offline reload and flush on its
    // own once connectivity returns.
    await page.reload();
    await expect(page.getByRole("status").first()).toContainText("دون اتصال", {
      timeout: 30_000,
    });

    await page.context().setOffline(false);
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });

    const after = await fetchRecords(await loginTeacher());
    const newlyAbsent = after.filter(
      (r) => r.attendance === "absent" && before.get(r.id) !== "absent"
    );
    expect(newlyAbsent.length).toBeGreaterThanOrEqual(1);
  });
});
