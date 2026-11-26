import { expect, test, type Locator, type Page } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { seededUsers } from "./helpers/fixtures";

async function tabUntilFocused(target: Locator, maxTabs = 10) {
  for (let i = 0; i < maxTabs; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await target.page().keyboard.press("Tab");
  }
}

test.describe("Keyboard navigation", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("the login form is fully operable with the keyboard only", async ({
    page,
  }) => {
    const credentials = seededUsers.admin;
    await page.goto("/login");

    const nationalId = page.getByLabel("رقم الهوية");
    const password = page.getByLabel("كلمة المرور");
    const submit = page.getByRole("button", { name: "تسجيل الدخول" });

    await tabUntilFocused(nationalId);
    await expect(nationalId).toBeFocused();
    await page.keyboard.type(credentials.phone);

    await tabUntilFocused(password);
    await expect(password).toBeFocused();
    await page.keyboard.type(credentials.password);

    await tabUntilFocused(submit);
    await expect(submit).toBeFocused();
    await page.keyboard.press("Enter");

    // A keyboard-only login lands a real, working session.
    await expect(page).toHaveURL("/", { timeout: 60_000 });
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 60_000 });
  });

  test("a modal dialog manages focus: initial focus, trap, and restore", async ({
    page,
  }) => {
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    const trigger = page.getByRole("button", { name: "إضافة اختبار" });
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const focusInsideDialog = () =>
      dialog.evaluate((d) => d.contains(document.activeElement));

    // 1. Opening the dialog moves focus inside it.
    await expect.poll(focusInsideDialog).toBe(true);

    // 2. Tab (and Shift+Tab) cycle within the dialog and never escape to
    // the page behind it. 25 presses cover more than one full cycle.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      expect(await focusInsideDialog()).toBe(true);
    }
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusInsideDialog()).toBe(true);
    }

    // 3. Escape closes the dialog and focus returns to the trigger.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
