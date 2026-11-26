import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { loginViaUi, logoutViaUi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, knownOtp, seededIds, seededUsers } from "./helpers/fixtures";

// Only the local E2E database used by the existing seed_e2e command.
function manageShell(code: string) {
  execFileSync("python3", ["manage.py", "shell", "-c", code], {
    cwd: path.resolve(__dirname, "../../backend"),
    stdio: "ignore",
  });
}

test.describe("Authentication flows", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("login via UI persists the session and logout clears it", async ({
    page,
  }) => {
    await loginViaUi(page, "admin");

    await expect(page).toHaveURL("/");
    await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible();

    await logoutViaUi(page);

    await expect(page).toHaveURL(/\/login$/);
    const tokens = await page.evaluate(() => ({
      access: localStorage.getItem("access_token"),
      refresh: localStorage.getItem("refresh_token"),
    }));

    expect(tokens.access).toBeNull();
    expect(tokens.refresh).toBeNull();
  });

  test("logout during the initial download stays quiet (no sync crash)", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));

    // Log in and immediately log out, while the initial full-DB download
    // is still streaming. The save path must notice the locked session and
    // stop quietly instead of throwing "DB session not unlocked".
    await loginViaUi(page, "admin");
    await expect(page).toHaveURL("/");
    await logoutViaUi(page);
    await page.waitForURL(/\/login$/, { waitUntil: "commit" });
    await page.waitForTimeout(3000);

    // The aborted save must not crash or corrupt anything.
    expect(
      consoleErrors.filter(
        (e) =>
          e.includes("applyPullResponse failed") ||
          e.includes("DB session not unlocked")
      )
    ).toEqual([]);

    // And the next login must fully recover: the download restarts and the
    // app reaches its synced state.
    await loginViaUi(page, "admin");
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("button", { name: "متزامن" })).toBeVisible({
      timeout: 60_000,
    });
    expect(
      consoleErrors.filter((e) => e.includes("DB session not unlocked"))
    ).toEqual([]);
  });

  test("login shows invalid credentials and then a lockout message", async ({
    page,
  }) => {
    await page.goto("/login");

    await page.getByLabel("رقم الهوية").fill(seededUsers.student.phone);
    await page.getByLabel("كلمة المرور").fill("wrong-password");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await page.getByRole("button", { name: "تسجيل الدخول" }).click();
      await expect(
        page.getByText("رقم الهوية أو كلمة المرور غير صحيحة.")
      ).toBeVisible();
    }

    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(
      page.getByText("تم قفل الحساب مؤقتًا بسبب محاولات تسجيل الدخول الفاشلة المتكررة.")
    ).toBeVisible();
  });

  test("password reset guards invalid entry and supports a successful reset", async ({
    page,
  }) => {
    await page.goto("/login/verify-otp");
    await expect(page).toHaveURL(/\/login\/forgot-password$/);

    await page.goto("/login/reset-password");
    await expect(page).toHaveURL(/\/login\/forgot-password$/);

    await page.goto("/login/forgot-password");
    await page.getByLabel("رقم الهوية").fill(seededUsers.student.phone);
    await page.getByRole("button", { name: "إرسال رمز التحقق" }).click();
    await expect(page).toHaveURL(/\/login\/verify-otp$/);

    seedE2E({ otpCode: knownOtp });

    const otpInputs = page.locator('input[inputmode="numeric"]');
    for (const [index, digit] of knownOtp.split("").entries()) {
      await otpInputs.nth(index).fill(digit);
    }

    await page.getByRole("button", { name: "تحقق من الرمز" }).click();
    await expect(page).toHaveURL(/\/login\/reset-password$/);

    await page.getByLabel("كلمة المرور الجديدة").fill("NewStudentPass123!");
    await page.getByLabel("تأكيد كلمة المرور").fill("MismatchPass123!");
    await page.getByRole("button", { name: "تأكيد وحفظ" }).click();
    await expect(page.getByText("كلمتا المرور غير متطابقتين")).toBeVisible();

    await page.getByLabel("كلمة المرور الجديدة").fill("NewStudentPass123!");
    await page.getByLabel("تأكيد كلمة المرور").fill("NewStudentPass123!");
    await page.getByRole("button", { name: "تأكيد وحفظ" }).click();

    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("رقم الهوية").fill(seededUsers.student.phone);
    await page.getByLabel("كلمة المرور").fill("NewStudentPass123!");
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(page).toHaveURL("/student");
  });

  test("a second tab unlocks the encrypted DB via the shared session", async ({
    page,
    context,
  }) => {
    await loginViaUi(page, "admin");
    await expect(page).toHaveURL("/");
    await expect(page.getByText("عدد الطلاب المسجلين")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem("_dbk"))))
      .toBe(true);

    // A new tab has its own sessionStorage, so the key can only arrive via
    // the BroadcastChannel share from the first tab — not via storage.
    const tab2 = await context.newPage();
    await tab2.goto("/");
    await expect(tab2).toHaveURL("/");
    await expect(tab2.getByText("عدد الطلاب المسجلين")).toBeVisible({
      timeout: 30_000,
    });
    await expect(tab2.getByText("Student One").first()).toBeVisible({
      timeout: 60_000,
    });
  });

  test("password change re-wraps the local DB and the old password dies", async ({
    page,
    context,
  }) => {
    const credentials = seededUsers.teacher;
    const newPassword = "NewTeacherPass123!";

    await loginViaUi(page, "teacher");
    await expect(page).toHaveURL("/");
    // Wait for the initial download so the post-change login has data to
    // verify against, then change the password.
    await expect(page.getByText(/تنزيل البيانات في الخلفية/)).toHaveCount(0, {
      timeout: 60_000,
    });

    await page.goto("/profile/password");
    await expect(
      page.getByRole("heading", { name: "تغيير كلمة المرور" })
    ).toBeVisible();
    await page.screenshot({ path: "test-results/profile-password-form.png" });
    // Accessible-name regression: these getByLabel lookups only resolve
    // while each label stays programmatically associated with its input.
    await page.getByLabel("كلمة المرور الحالية", { exact: true }).fill(credentials.password);
    await page.getByLabel("كلمة المرور الجديدة", { exact: true }).fill(newPassword);
    await page.getByLabel("تأكيد كلمة المرور الجديدة", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "حفظ كلمة المرور", exact: true }).click();
    await expect(page.getByText("تم تغيير كلمة المرور بنجاح.")).toBeVisible({
      timeout: 30_000,
    });

    await logoutViaUi(page);
    await expect(page).toHaveURL(/\/login$/);

    // The old password must die server-side.
    await page.getByLabel("رقم الهوية").fill(credentials.phone);
    await page.getByLabel("كلمة المرور").fill(credentials.password);
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(
      page.getByText("رقم الهوية أو كلمة المرور غير صحيحة.")
    ).toBeVisible({ timeout: 30_000 });

    // The new password works online.
    await page.getByLabel("كلمة المرور").fill(newPassword);
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(page).toHaveURL("/");
    await expect
      .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem("_dbk"))), {
        timeout: 30_000,
      })
      .toBe(true);

    // And the re-wrapped local verifier accepts the new password offline.
    await page.goto("/login");
    await context.setOffline(true);
    await page.getByLabel("رقم الهوية").fill(credentials.phone);
    await page.getByLabel("كلمة المرور").fill(newPassword);
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    await expect(page).toHaveURL("/", { timeout: 30_000 });
    await expect(page.getByText("أنت تعمل دون اتصال بالإنترنت")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("account locks after 5 failed logins and unlocks after the window", async ({
    request,
  }) => {
    // Teacher Two (0599100011/0011) is seeded but not part of seededUsers.
    const credentials = { phone: "0599100011", password: "0011" };
    const login = (password: string) =>
      request.post(`${apiBaseUrl}/api/auth/login/`, {
        data: { national_id: credentials.phone, password },
      });

    for (let i = 0; i < 5; i += 1) {
      const res = await login("wrong-password");
      expect(res.status()).toBe(401);
    }

    // The 5/min login throttle would mask the lockout response with a 429;
    // clear the throttle cache so the lockout logic itself is observed.
    manageShell("from django.core.cache import cache; cache.clear()");

    const locked = await login(credentials.password);
    expect(locked.status()).toBe(401);
    const lockedBody = await locked.json();
    expect(JSON.stringify(lockedBody)).toContain("تم قفل الحساب");

    // Simulate the 30-minute window elapsing, then the correct password
    // must sign in again and reset the counters.
    manageShell(
      "from django.utils import timezone; from datetime import timedelta; from accounts.models import User; " +
        `u = User.objects.get(national_id='${credentials.phone}'); ` +
        "u.lockout_until = timezone.now() - timedelta(minutes=1); u.save()"
    );
    manageShell("from django.core.cache import cache; cache.clear()");

    const unlocked = await login(credentials.password);
    expect(unlocked.status()).toBe(200);
    const { data } = await unlocked.json();
    expect(data.access).toBeTruthy();
  });
});

test("account switch mid-install aborts the stalled download, wipes, and rescopes", async ({
  page,
}) => {
  // Hold the teacher's first sync pull so the install is provably in flight,
  // then switch accounts. Observed guarantees (evidence-backed, 2026-11-26):
  // logout aborts the in-flight fetch ("Failed to fetch", handled quietly),
  // the next login wipes on user mismatch, and the final local DB is scoped
  // to the new user only. A stale payload completion cannot reach the save
  // path through this shape because the fetch is dead by then.
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  let releasePull!: () => void;
  const pullGate = new Promise<void>((resolve) => {
    releasePull = resolve;
  });
  let seen = 0;
  await page.route("**/api/sync/pull/", async (route) => {
    if (seen++ === 0) {
      await pullGate;
    }
    await route.continue();
  });

  await loginViaUi(page, "teacher");
  await expect(page).toHaveURL("/");
  // The teacher install is underway and parked on the held pull.
  await expect(page.getByText("جاري تجهيز الوضع المحلي")).toBeVisible({
    timeout: 30_000,
  });

  await logoutViaUi(page);
  await page.waitForURL(/\/login$/, { waitUntil: "commit" });
  // Let the logout-abort settle, then release the dead request's gate.
  await page.waitForTimeout(1500);
  releasePull();

  // Already on /login after logout; fill directly (a goto would race the
  // app's own navigation).
  await page.waitForLoadState("load");
  await page.getByLabel("رقم الهوية").fill(seededUsers.student.phone);
  await page.getByLabel("كلمة المرور").fill(seededUsers.student.password);
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  await expect(page).toHaveURL(/\/student$/);

  // Student install completes (fresh after the mismatch wipe).
  await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
    timeout: 90_000,
  });

  // RLS in the offline copy: exactly the student's own row.
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const req = indexedDB.open("noor_alhuda_local");
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const rows = await new Promise<Array<{ id: string }>>(
            (resolve, reject) => {
              const tx = db.transaction("students", "readonly");
              const q = tx.objectStore("students").getAll();
              q.onsuccess = () => resolve(q.result as Array<{ id: string }>);
              q.onerror = () => reject(q.error);
            },
          );
          db.close();
          return rows.map((r) => r.id);
        }),
      { timeout: 30_000 },
    )
    .toEqual([seededIds.student]);

  // The abort was handled quietly: no uncaught errors surfaced.
  expect(pageErrors).toEqual([]);
});
