import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { seededIds } from "./helpers/fixtures";

test.describe("visual proof captures", () => {
  test.beforeEach(() => seedE2E());

  test("capture key screens", async ({ page }) => {
    await page.goto("/login");
    await page.screenshot({ path: "/downloads/noor-01-login.png" });

    await loginViaApi(page, "admin");
    await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible();
    await page.screenshot({ path: "/downloads/noor-02-admin-dashboard.png", fullPage: true });

    await page.goto("/plans");
    await expect(page.getByText("Student One").first()).toBeVisible();
    await page.screenshot({ path: "/downloads/noor-03-plans.png", fullPage: true });

    await page.goto("/attendance");
    await expect(page.getByText("Student One").first()).toBeVisible();
    await page.screenshot({ path: "/downloads/noor-04-attendance.png", fullPage: true });

    await page.goto(`/students/${seededIds.student}`);
    await expect(page.getByText("Student One").first()).toBeVisible();
    await page.screenshot({ path: "/downloads/noor-05-student-detail.png", fullPage: true });

    await page.goto("/leaderboard");
    await page.screenshot({ path: "/downloads/noor-06-leaderboard.png", fullPage: true });
  });

  test("capture mobile shell", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginViaApi(page, "student");
    await page.screenshot({ path: "/downloads/noor-07-student-mobile.png", fullPage: true });
  });
});
