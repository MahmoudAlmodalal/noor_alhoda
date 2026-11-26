import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";

test.describe("Outbox details modal", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("a permanently rejected op appears with its reason and can be dropped", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // The server permanently rejects every op in the next push (validation).
    await page.context().route("**/api/sync/push**", (route) => {
      const body = route.request().postDataJSON() as {
        ops: Array<{ client_id: string }>;
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            results: body.ops.map((op) => ({
              client_id: op.client_id,
              status: "error",
              error: { code: "validation", message: "بيانات غير صالحة للاختبار" },
            })),
            server_time: new Date().toISOString(),
          },
        }),
      });
    });

    const title = `عملية مرفوضة ${Date.now()}`;
    await page.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await dialog.getByRole("button", { name: "Student One", exact: true }).click();
    await dialog.locator('input[placeholder="مثال: اختبار شهري"]').fill(title);
    await dialog.getByRole("button", { name: "جدولة", exact: true }).click();

    // Permanent rejection: the mutation keeps the dialog open with the
    // error (nothing is lost silently), the op stays in the outbox as an
    // error, and the badge offers the details view.
    await page.waitForTimeout(3_000);
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const detailsButton = page.getByRole("button", { name: "التفاصيل" });
    await expect(detailsButton).toBeVisible({ timeout: 30_000 });

    await detailsButton.click();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal.getByText("إنشاء اختبار", { exact: true })).toBeVisible();
    await expect(modal.getByText(/فشل \(1 محاولات\)/)).toBeVisible();
    await expect(modal.getByText(/سبب الفشل/)).toBeVisible();
    await expect(modal.getByText(/بيانات غير صالحة للاختبار/)).toBeVisible();

    // Drop the failed op: it leaves the modal and the badge heals.
    await modal.getByTitle("حذف هذه العملية المعلقة").click();
    await expect(modal.getByText(/سبب الفشل/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });
  });
});
