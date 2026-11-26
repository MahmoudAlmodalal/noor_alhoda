import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

test.describe("Push sync resilience", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("an aborted push retains the op and delivers it exactly once after recovery", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const title = `مزامنة متقطعة ${Date.now()}`;
    await loginViaApi(page, "teacher");
    await page.goto("/evaluations");
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // Deterministically break only the push endpoint: the mutation must be
    // durably queued on the device even though the confirmation fails.
    await page.context().route("**/api/sync/push**", (route) => route.abort());

    await page.getByRole("button", { name: "إضافة اختبار" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ابحث عن طالب").fill("Student One");
    await dialog.getByRole("button", { name: "Student One", exact: true }).click();
    await dialog.locator('input[placeholder="مثال: اختبار شهري"]').fill(title);
    await dialog.getByRole("button", { name: "جدولة", exact: true }).click();

    // The confirmation fails, so the dialog must NOT close and the entered
    // data must not be lost — but the optimistic write + outbox op are
    // already durable on the device.
    await page.waitForTimeout(5_000);
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The record exists locally right away (optimistic write), even though
    // the push failed.
    await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 });

    // Repair the network. The queued op must flush by itself (heartbeat /
    // outbox triggers) with no further user action.
    await page.context().unroute("**/api/sync/push**");

    const credentials = seededUsers.teacher;
    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: { national_id: credentials.phone, password: credentials.password },
    });
    const { data } = await login.json();
    const fetchCount = async () => {
      const response = await request.get(
        `${apiBaseUrl}/api/evaluations/?student_id=${seededIds.student}`,
        { headers: { Authorization: `Bearer ${data.access}` } }
      );
      const records = (await response.json()).data as Array<{ title: string }>;
      return records.filter((r) => r.title === title).length;
    };

    // Exactly-once delivery: appears once after recovery...
    await expect.poll(fetchCount, { timeout: 120_000 }).toBe(1);
    // ...and stays exactly once after the next heartbeat window (no
    // duplicate re-delivery from the retained outbox row).
    await page.waitForTimeout(35_000);
    expect(await fetchCount()).toBe(1);
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });
  });
});
