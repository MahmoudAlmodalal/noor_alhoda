import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";

test.describe("Cross-tab data sync", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("an edit in one tab reaches a second tab through the server", async ({
    page,
    context,
  }) => {
    const title = `اختبار بين التبويبات ${Date.now()}`;
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // Second tab: unlocks via the BroadcastChannel session share and opens
    // the same page.
    const tab2 = await context.newPage();
    await tab2.goto("/evaluations");
    await expect(
      tab2.getByRole("button", { name: "إضافة اختبار" })
    ).toBeVisible({ timeout: 30_000 });

    // Create an evaluation in tab 1 while online; it optimistically appears
    // locally and pushes to the server.
    await page.bringToFront();
    await page.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await dialog.getByRole("button", { name: "Student One", exact: true }).click();
    await dialog.locator('input[placeholder="مثال: اختبار شهري"]').fill(title);
    await dialog.getByRole("button", { name: "جدولة", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("article").filter({ hasText: title })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });

    // Focusing tab 2 triggers a pull; the new evaluation must appear there
    // without any local edit in that tab.
    await tab2.bringToFront();
    await expect(tab2.locator("article").filter({ hasText: title })).toBeVisible({
      timeout: 60_000,
    });
  });
});
