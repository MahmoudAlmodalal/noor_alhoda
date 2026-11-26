import { test, expect } from "@playwright/test";
import { loginViaApi } from "./helpers/auth";
import { seededIds } from "./helpers/fixtures";

test("teacher detail page crash capture", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e && e.message ? e.message : e)));
  await loginViaApi(page, "teacher");
  await page.goto(`/teachers/${seededIds.teacher}`);
  await page.waitForTimeout(5000);
  const crashed = await page.getByText("حدث خطأ غير متوقع").count();
  console.log("[crash] boundary shown:", crashed, "pageerrors:", JSON.stringify(errors).slice(0, 900));
  expect(crashed).toBe(0);
});
