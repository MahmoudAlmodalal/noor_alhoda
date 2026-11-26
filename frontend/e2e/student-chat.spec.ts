import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { seededIds } from "./helpers/fixtures";

test.describe("Teacher-student chat page", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("teacher opens the chat, sees the empty state, sends a message that persists", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "teacher");

    await page.goto(`/students/${seededIds.student}/chat`);

    // Empty conversation renders the designed empty state.
    await expect(page.getByText("لا توجد رسائل بعد")).toBeVisible({
      timeout: 30_000,
    });

    // Send a message through the composer.
    const body = `رسالة اختبار ${Date.now()}`;
    await page.getByRole("textbox", { name: "حقل كتابة الرسالة" }).fill(body);
    await page.getByRole("button", { name: "إرسال الرسالة" }).click();
    await expect(page.getByText(body)).toBeVisible({ timeout: 30_000 });

    // It survives a reload, proving a server round-trip rather than local echo.
    await page.reload();
    await expect(page.getByText(body)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("لا توجد رسائل بعد")).toHaveCount(0);
  });
});
