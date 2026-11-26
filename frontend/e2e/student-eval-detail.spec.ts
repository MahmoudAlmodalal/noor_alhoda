import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

test.describe("Student evaluation detail page", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("a graded evaluation opens its detail from the list; a bad id shows the empty state", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const title = `اختبار تفصيلي ${Date.now()}`;

    // A graded evaluation for Student One, created as the teacher.
    const cred = seededUsers.teacher;
    const loginRes = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: { national_id: cred.phone, password: cred.password },
    });
    const { data: tokens } = await loginRes.json();
    const createRes = await request.post(`${apiBaseUrl}/api/evaluations/`, {
      headers: { Authorization: `Bearer ${tokens.access}` },
      data: {
        student_id: seededIds.student,
        title,
        scheduled_date: new Date().toISOString().slice(0, 10),
        surah_range: "سورة البقرة 1-10",
        score: 88,
      },
    });
    expect(createRes.ok()).toBe(true);
    const created = (await createRes.json()).data as { id: string };
    // Grading is a separate event: a bare create keeps status "scheduled",
    // and the detail page only renders the grade for a graded evaluation.
    const gradeRes = await request.patch(
      `${apiBaseUrl}/api/evaluations/${created.id}/`,
      {
        headers: { Authorization: `Bearer ${tokens.access}` },
        data: { score: 88, status: "passed" },
      }
    );
    expect(gradeRes.ok()).toBe(true);

    await loginViaApi(page, "student");
    await page.goto("/student/evaluations");
    // The list defaults to the "قادمة" (upcoming) tab; a graded evaluation
    // lives under "الكل" / "ناجحة".
    await page.getByRole("button", { name: /الكل/ }).click();
    await page.getByRole("link", { name: new RegExp(title.slice(0, 20)) }).first().click();

    await expect(page).toHaveURL(/\/student\/evaluations\/[0-9a-f-]+/);
    await expect(page.getByRole("heading", { name: title })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText("سورة البقرة 1-10", { exact: true })).toBeVisible();
    // The grade renders as "الدرجة: 88.00 / 100.00".
    await expect(page.getByText(/الدرجة: 88/)).toBeVisible();

    // A non-existent evaluation id renders the designed empty state.
    await page.goto("/student/evaluations/00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("لم نجد الاختبار")).toBeVisible({ timeout: 30_000 });
  });
});
