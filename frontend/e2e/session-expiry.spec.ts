import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";

test.describe("Session expiry mid-use", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("a dead access+refresh pair bounces to login with the expiry reason", async ({
    page,
  }) => {
    await loginViaApi(page, "teacher");

    // Simulate a session whose access AND refresh tokens are both dead
    // (expired or revoked server-side): the next API call must 401, the
    // refresh attempt must fail, and the app must end at the login page
    // with the session-expired explanation — not a dead dashboard.
    await page.evaluate(() => {
      localStorage.setItem("access_token", "dead-access-token");
      localStorage.setItem("refresh_token", "dead-refresh-token");
    });

    // The app's 401 handler hard-redirects mid-load, which aborts this
    // navigation — that abort IS the behavior under test.
    await page.goto("/students").catch(() => undefined);
    await expect(page).toHaveURL(/\/login\?reason=session_expired/, {
      timeout: 30_000,
    });
    await expect(
      page.getByText("انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجدداً.")
    ).toBeVisible();
  });
});
