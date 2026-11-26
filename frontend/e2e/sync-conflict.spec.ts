import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

async function serverEvaluations(request: APIRequestContext) {
  const credentials = seededUsers.teacher;
  const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
    data: { national_id: credentials.phone, password: credentials.password },
  });
  const { data } = await login.json();
  const response = await request.get(
    `${apiBaseUrl}/api/evaluations/?student_id=${seededIds.student}`,
    { headers: { Authorization: `Bearer ${data.access}` } }
  );
  return (await response.json()).data as Array<{ id: string; title: string; score: string }>;
}

async function loginAndOpenEvaluations(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaApi(page, "teacher");
  await page.goto("/evaluations");
  await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
    timeout: 60_000,
  });
  return page;
}

test.describe("Last-write conflict between two devices", () => {
  test("two offline grades of the same evaluation converge to one server truth", async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const title = `تعارض جهازين ${Date.now()}`;
    seedE2E();

    // Create the evaluation server-side so both devices pull it.
    const cred = seededUsers.teacher;
    const loginRes = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: { national_id: cred.phone, password: cred.password },
    });
    const { data: tokens } = await loginRes.json();
    const createRes = await request.post(`${apiBaseUrl}/api/evaluations/`, {
      headers: { Authorization: `Bearer ${tokens.access}` },
      data: { student_id: seededIds.student, title, scheduled_date: new Date().toISOString().slice(0, 10) },
    });
    expect(createRes.ok()).toBe(true);

    // Two independent devices (separate contexts = separate IndexedDBs).
    const deviceA = await loginAndOpenEvaluations(browser);
    await expect(deviceA.locator("article").filter({ hasText: title })).toBeVisible({
      timeout: 60_000,
    });
    const deviceB = await loginAndOpenEvaluations(browser);
    await expect(deviceB.locator("article").filter({ hasText: title })).toBeVisible({
      timeout: 60_000,
    });

    // Both go offline and grade the SAME evaluation differently.
    const grade = async (page: Page, score: string) => {
      const card = page.locator("article").filter({ hasText: title });
      await card.getByRole("button", { name: "تقييم الاختبار" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "ناجح", exact: true }).click();
      await dialog.getByLabel("الدرجة", { exact: true }).fill(score);
      await dialog.getByRole("button", { name: "حفظ التقييم" }).click();
      await expect(dialog).toHaveCount(0);
    };
    await deviceA.context().setOffline(true);
    await deviceB.context().setOffline(true);
    await grade(deviceA, "90");
    await grade(deviceB, "50");

    // Device A reconnects first: its grade becomes the server truth.
    await deviceA.context().setOffline(false);
    await expect(
      deviceA.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 60_000 });

    // Device B reconnects: its stale-base push meets server authority.
    const pushStatuses: string[] = [];
    deviceB.on("response", (response) => {
      if (response.url().endsWith("/api/sync/push/") && response.request().method() === "POST") {
        void response.json().then((body) => {
          for (const r of (body?.data?.results ?? []) as Array<{ status: string }>) {
            pushStatuses.push(r.status);
          }
        }).catch(() => undefined);
      }
    });
    await deviceB.context().setOffline(false);
    await expect(
      deviceB.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 60_000 });

    // Exactly one record on the server, holding the first-synced grade.
    const saved = (await serverEvaluations(request)).filter((r) => r.title === title);
    expect(saved).toHaveLength(1);
    console.log(`[conflict] server score after both syncs: ${saved[0].score}`);
    expect(saved[0].score).toBe("90.00");
    // The LWW conflict path was genuinely exercised: device B's push was
    // answered with a per-op conflict status, not silently accepted.
    console.log(`[conflict] device B push statuses: ${pushStatuses.join(",")}`);
    expect(pushStatuses).toContain("conflict");

    // Convergence: device B must end up showing the server's 90, not its
    // own losing 50 — after a reload it reads a fresh local copy.
    await deviceB.reload();
    await deviceB.getByRole("button", { name: "المنتهية", exact: true }).click();
    const cardB = deviceB.locator("article").filter({ hasText: title });
    await expect(cardB).toContainText("90", { timeout: 60_000 });
    await expect(cardB).not.toContainText("50");

    await deviceA.context().close();
    await deviceB.context().close();
  });
});
