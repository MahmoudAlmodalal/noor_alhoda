import { expect, test } from "@playwright/test";
import fs from "node:fs/promises";

import { loginViaApi, loginViaUi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

test.describe("Workflow coverage", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("admin can create, edit, assign, and delete a student", async ({
    page,
  }) => {
    const suffix = Date.now().toString().slice(-6);
    const initialName = `Workflow Student ${suffix}`;
    const updatedName = `Workflow Student Updated ${suffix}`;

    await loginViaApi(page, "admin");
    await page.goto("/students/register");
    await page.getByRole("button", { name: /إضافة بيانات تفصيلية/ }).click();

    await page.getByLabel("رقم الهوية:").first().fill(`970500${suffix}`);
    await page.getByLabel("اسم الطالب الرباعي *").fill(initialName);
    await page.getByLabel("تاريخ الميلاد:").fill("2014-01-01");
    await page.locator("select").nth(1).selectOption({ label: "الصف الخامس" });
    await page.getByLabel("رقم الجوال:").first().fill(`970588${suffix}`);
    await page.getByLabel("عنوان السكن:").fill("Test Address");
    await page.getByLabel("الاسم رباعي:").fill("Workflow Guardian");
    await page.getByLabel("رقم الهوية:").nth(1).fill(`970600${suffix}`);
    await page.getByLabel("رقم الجوال:").nth(1).fill(`970577${suffix}`);
    await page
      .getByRole("button", { name: "حفظ كل البيانات وإصدار البطاقة" })
      .click();

    await expect(page).toHaveURL("/students");
    await expect(page.getByText(initialName).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 30_000,
    });
    await page.getByLabel("البحث عن طالب").fill(initialName);

    await page
      .getByRole("button", { name: `تعديل الطالب ${initialName}` })
      .click();
    await page.getByLabel("الاسم رباعي").fill(updatedName);
    await page.getByRole("button", { name: "حفظ التعديلات" }).click();
    await expect(page.getByText("تم تحديث بيانات الطالب بنجاح")).toBeVisible({
      timeout: 10_000,
    });
    await page.getByLabel("البحث عن طالب").fill(updatedName);
    await expect(page.getByText(updatedName).first()).toBeVisible({
      timeout: 30_000,
    });

    await page
      .getByRole("button", { name: `تعيين محفظ للطالب ${updatedName}` })
      .click();
    await page.getByLabel("اختر المحفظ").selectOption({ label: "Teacher One" });
    await page.getByRole("button", { name: "حفظ التعيين" }).click();

    const studentNationalId = `970500${suffix}`;
    await page.getByLabel("البحث عن طالب").fill(studentNationalId);
    const studentCard = page
      .getByText(studentNationalId)
      .locator("xpath=ancestor::div[.//button[contains(@aria-label, 'حذف الطالب')]][1]");
    await expect(studentCard).toBeVisible({ timeout: 30_000 });
    await expect(studentCard).toContainText("الشيخ Teacher One", {
      timeout: 30_000,
    });
    await studentCard.getByRole("button", { name: /حذف الطالب/ }).click();
    await page.getByRole("button", { name: "نعم، احذف" }).click();
    await expect(page.getByText(studentNationalId)).toHaveCount(0, {
      timeout: 30_000,
    });
  });

  test("teacher attendance saves persist after reload", async ({ page }) => {
    await loginViaApi(page, "teacher");
    await page.goto("/attendance");

    await page.getByRole("button", { name: "مستأذن" }).click();
    await page.getByRole("button", { name: "حفظ الكل" }).click();
    await expect(page.getByText("تم حفظ الحضور والتقييم بنجاح")).toBeVisible();

    await page.reload();

    await expect(page.getByRole("button", { name: "مستأذن" })).toHaveClass(
      /bg-attend-excused-bg/
    );
  });

  test("memorization recorded by the teacher appears on the student's tasks page", async ({
    page,
    request,
  }) => {
    test.skip(
      new Date().getDay() === 5,
      "Daily records cannot be recorded on Fridays"
    );

    const now = new Date();
    const today = now.toLocaleDateString("en-CA");
    const dayKey = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][
      now.getDay()
    ];

    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: {
        national_id: seededUsers.teacher.phone,
        password: seededUsers.teacher.password,
      },
    });
    const { data } = await login.json();
    const headers = { Authorization: `Bearer ${data.access}` };

    // Record today's memorization for Student One exactly as the attendance
    // form would (create-or-update so repeated same-day runs stay green).
    const surah = "البلد";
    const payload = {
      student_id: seededIds.student,
      date: today,
      day: dayKey,
      attendance: "present",
      surah_name: surah,
      from_ayah: 1,
      to_ayah: 10,
      required_verses: 10,
      achieved_verses: 8,
      memorized_lines: 5,
      quality: "excellent",
    };
    const list = await request.get(`${apiBaseUrl}/api/records/?date=${today}`, {
      headers,
    });
    const existing = (
      (await list.json()).data as Array<{ id: string; student_id: string }>
    ).find((r) => r.student_id === seededIds.student);
    const save = existing
      ? await request.patch(`${apiBaseUrl}/api/records/${existing.id}/`, {
          headers,
          data: payload,
        })
      : await request.post(`${apiBaseUrl}/api/records/create/`, {
          headers,
          data: payload,
        });
    expect(save.ok()).toBeTruthy();

    // A fresh student session downloads the new record and surfaces it.
    // Require the initial download to actually run and get data back: a
    // "banner is absent" check passes trivially in the stuck state where
    // the download never starts (login + /me succeed, zero pulls).
    const initialPull = page.waitForResponse(
      (r) =>
        r.url().includes("/api/sync/pull") &&
        r.request().method() === "GET" &&
        r.ok(),
      { timeout: 60_000 }
    );
    // loginViaUi does not wait for the post-login navigation, so assert the
    // student home URL before relying on the session.
    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/, { timeout: 30_000 });
    await initialPull;

    await page.goto("/student/tasks");
    await expect(page.getByText(surah)).toBeVisible({ timeout: 30_000 });
  });

  // Previously quarantined (2026-11-26): the student's fresh session
  // intermittently never started the initial download — login 200 +
  // auth/me 200 but ZERO /api/sync/pull, no banner, no error. Mitigated by
  // the AuthContext self-healing watchdog (re-kicks a stalled install and
  // re-arms a download that never started); this test now asserts the pull
  // actually happens instead of relying on the banner being absent.
  test("an evaluation scheduled by the teacher appears on the student's evaluations page", async ({
    page,
    request,
  }) => {
    const title = `اختبار E2E ${Date.now()}`;
    const today = new Date().toLocaleDateString("en-CA");

    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: {
        national_id: seededUsers.teacher.phone,
        password: seededUsers.teacher.password,
      },
    });
    const { data } = await login.json();

    const create = await request.post(`${apiBaseUrl}/api/evaluations/`, {
      headers: { Authorization: `Bearer ${data.access}` },
      data: {
        student_id: seededIds.student,
        title,
        surah_range: "الفاتحة - الناس",
        scheduled_date: today,
        evaluation_type: "combined",
      },
    });
    expect(create.ok()).toBeTruthy();

    // A fresh student session downloads the evaluation and lists it.
    // Require the initial download to actually run and get data back: a
    // "banner is absent" check passes trivially in the stuck state where
    // the download never starts (login + /me succeed, zero pulls).
    const initialPull = page.waitForResponse(
      (r) =>
        r.url().includes("/api/sync/pull") &&
        r.request().method() === "GET" &&
        r.ok(),
      { timeout: 60_000 }
    );
    // loginViaUi does not wait for the post-login navigation, so assert the
    // student home URL before relying on the session.
    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/, { timeout: 30_000 });
    await initialPull;

    await page.goto("/student/evaluations");
    await expect(page.getByText(title)).toBeVisible({ timeout: 30_000 });
  });

  test("student report download returns a non-empty PDF", async ({ page }) => {
    await loginViaApi(page, "admin");
    await page.goto(`/students/${seededIds.student}`);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "تحميل التقرير" }).click();
    const download = await downloadPromise;
    const filePath = await download.path();

    expect(filePath).toBeTruthy();
    const stat = await fs.stat(filePath!);
    expect(stat.size).toBeGreaterThan(0);
    const contents = await fs.readFile(filePath!);
    expect(contents.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
