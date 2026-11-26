import { expect, test } from "@playwright/test";

import { loginViaUi } from "../e2e/helpers/auth";
import { seedE2E } from "../e2e/helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "../e2e/helpers/fixtures";

// Investigation: fresh student logins intermittently never start the initial
// download (login 200, auth/me 200, ZERO /api/sync/pull, no banner, no error).
// Seen in workflows.spec.ts cross-role tests: passed 02:37-02:38, failed
// consistently in suite/full-board context from ~02:44 on 2026-11-26.
// This spec is the executable reproduction with full event capture.

test.describe("initial download investigation", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("fresh student login starts and completes the initial download", async ({
    page,
    request,
  }, testInfo) => {
    const events: string[] = [];
    page.on("console", (m) =>
      events.push(`[console:${m.type()}] ${m.text()}`)
    );
    page.on("pageerror", (e) => events.push(`[pageerror] ${e.message}`));
    page.on("request", (r) => {
      if (r.url().includes(":8000"))
        events.push(`[req] ${r.method()} ${r.url()}`);
    });
    page.on("response", (r) => {
      if (r.url().includes(":8000"))
        events.push(`[res] ${r.status()} ${r.url()}`);
    });

    // Teacher records today's memorization for Student One first, so the
    // student's initial download has something new to ship.
    const now = new Date();
    const today = now.toLocaleDateString("en-CA");
    const dayKey = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][
      now.getDay()
    ];
    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: {
        national_id: seededUsers.teacher.phone,
        password: seededUsers.teacher.password,
      },
    });
    const { data } = await login.json();
    const headers = { Authorization: `Bearer ${data.access}` };
    const save = await request.post(`${apiBaseUrl}/api/records/create/`, {
      headers,
      data: {
        student_id: seededIds.student,
        date: today,
        day: dayKey,
        attendance: "present",
        surah_name: "البلد",
        from_ayah: 1,
        to_ayah: 10,
        required_verses: 10,
        achieved_verses: 8,
        memorized_lines: 5,
        quality: "excellent",
      },
    });
    expect(save.ok() || save.status() === 400).toBeTruthy(); // 400 = already recorded today by a prior iteration

    await loginViaUi(page, "student");
    await expect(page).toHaveURL(/\/student$/, { timeout: 30_000 });

    // Core assertion 1: the initial download must actually START.
    let pullStarted = true;
    try {
      await expect
        .poll(() => events.some((e) => e.includes("/api/sync/pull")), {
          timeout: 45_000,
        })
        .toBe(true);
    } catch {
      pullStarted = false;
    }

    if (!pullStarted) {
      await testInfo.attach("events-no-pull", {
        body: events.join("\n"),
        contentType: "text/plain",
      });
    }
    expect(pullStarted, "initial download never issued /api/sync/pull").toBe(
      true
    );

    // Core assertion 2: it must COMPLETE (banner clears).
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    // Core assertion 3: the fresh data actually lands and renders.
    await page.goto("/student/tasks");
    await expect(page.getByText("البلد")).toBeVisible({ timeout: 30_000 });

    await testInfo.attach("events-full", {
      body: events.join("\n"),
      contentType: "text/plain",
    });
  });
});
