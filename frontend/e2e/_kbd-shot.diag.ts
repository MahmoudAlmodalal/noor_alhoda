import { expect, test } from "@playwright/test";
import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";

test("dialog focus visual proof", async ({ page }) => {
  test.setTimeout(120_000);
  seedE2E();
  await loginViaApi(page, "teacher");
  await page.goto("/evaluations");
  await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, { timeout: 60_000 });
  const trigger = page.getByRole("button", { name: "إضافة اختبار" });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.screenshot({ path: "/downloads/kbd-dialog-initial-focus.png" });
  // keyboard Tab moves focus with a visible focus ring
  await page.keyboard.press("Tab");
  await page.screenshot({ path: "/downloads/kbd-dialog-tab-focus.png" });
});
