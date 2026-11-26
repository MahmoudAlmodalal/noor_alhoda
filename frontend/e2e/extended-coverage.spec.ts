import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

function buildImportXlsx(): { file: string; nationalId: string } {
  // Fresh national id per run: the seed only clears fixture users, so a
  // fixed id would make the second run an update instead of a create.
  const nationalId = `999${String(Date.now() % 1_000_000).padStart(6, "0")}`;
  const file = path.join(os.tmpdir(), `e2e-students-import-${nationalId}.xlsx`);
  execFileSync("python3", [
    "-c",
    `from openpyxl import Workbook
wb = Workbook(); ws = wb.active
ws.append(["الاسم الرباعي", "رقم الهوية"])
ws.append(["Imported E2E Student", "${nationalId}"])
wb.save(${JSON.stringify(file)})
`,
  ]);
  return { file, nationalId };
}

test.describe("Extended coverage: exports, notifications, unassigned students", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("admin Excel export downloads a non-empty xlsx", async ({ page }) => {
    await loginViaApi(page, "admin");
    await page.goto("/students");

    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
    await page.getByRole("button", { name: "تصدير Excel" }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const path = await download.path();
    expect(path).toBeTruthy();
    // xlsx is a zip container: assert the PK magic bytes and real content.
    const fs = await import("node:fs/promises");
    const buf = await fs.readFile(path!);
    expect(buf.length).toBeGreaterThan(1000);
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });

  test("teacher notification marked read stays read after reload and sync", async ({
    page,
  }) => {
    await loginViaApi(page, "teacher");
    await page.goto("/notifications");

    await expect(page.getByText("1 غير مقروءة")).toBeVisible();
    await page.getByText("إعلان للمعلمين - E2E").click();
    await expect(page.getByText("0 غير مقروءة")).toBeVisible();

    // Let the outbox flush the read-state op, then prove the server state
    // survived: a full reload re-pulls and must still show zero unread.
    await expect(
      page.getByRole("button", { name: "متزامن", exact: true })
    ).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await expect(page.getByText("0 غير مقروءة")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("admin announcement fans out to the teacher's notifications", async ({
    page,
    request,
  }) => {
    const title = `إعلان E2E ${Date.now()}`;

    await loginViaApi(page, "admin");
    await page.goto("/notifications");
    await page.getByRole("button", { name: "إرسال إعلان" }).click();
    await page.getByLabel("عنوان الإعلان").fill(title);
    await page.getByLabel("رسالة الإعلان").fill("نص إعلان اختباري.");
    await page.getByRole("button", { name: "إرسال", exact: true }).click();
    await expect(page.getByText("تم إرسال الإعلان")).toBeVisible();

    // The server-side fan-out must have created the notification for the
    // teacher, not only echoed success to the admin.
    const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
      data: {
        national_id: seededUsers.teacher.phone,
        password: seededUsers.teacher.password,
      },
    });
    const { data } = await login.json();
    const response = await request.get(`${apiBaseUrl}/api/notifications/`, {
      headers: { Authorization: `Bearer ${data.access}` },
    });
    const items = (await response.json()).data as Array<{ title: string }>;
    expect(items.some((n) => n.title === title)).toBe(true);
  });

  test("teacher circle announcement reaches only their own ring's students", async ({
    page,
    request,
  }) => {
    const title = `إعلان حلقة E2E ${Date.now()}`;

    await loginViaApi(page, "teacher");
    await page.goto("/notifications");
    await page.getByRole("button", { name: "إرسال إعلان" }).click();
    await page.getByLabel("عنوان الإعلان").fill(title);
    await page.getByLabel("رسالة الإعلان").fill("نص إعلان الحلقة.");
    await page.getByRole("button", { name: "إرسال", exact: true }).click();
    await expect(page.getByText("تم إرسال الإعلان")).toBeVisible();

    const notificationsFor = async (phone: string, password: string) => {
      const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
        data: { national_id: phone, password },
      });
      const { data } = await login.json();
      const response = await request.get(`${apiBaseUrl}/api/notifications/`, {
        headers: { Authorization: `Bearer ${data.access}` },
      });
      return ((await response.json()).data as Array<{ title: string }>).map(
        (n) => n.title
      );
    };

    // Student One (…20/0020) is in this teacher's ring; Student Two
    // (…21/0021) belongs to another teacher and must not receive it.
    expect(await notificationsFor("0599100020", "0020")).toContain(title);
    expect(await notificationsFor("0599100021", "0021")).not.toContain(title);
  });

  test("admin Excel import creates the student end to end", async ({
    page,
  }) => {
    await loginViaApi(page, "admin");
    await page.goto("/students-db");

    const { file, nationalId } = buildImportXlsx();
    const dialogPromise = page.waitForEvent("dialog", { timeout: 60_000 });
    await page.locator('input[type="file"]').setInputFiles(file);
    const dialog = await dialogPromise;
    expect(dialog.message()).toContain("تم إنشاء 1 طالب");
    await dialog.accept();

    // The roster refreshes after import; the new student must be findable.
    await page.getByPlaceholder("بحث بالاسم أو رقم الهوية...").fill(nationalId);
    // Earlier runs leave other imports with the same display name, so pin
    // the assertion to the row carrying this run's unique national id.
    const importedRow = page.getByRole("row").filter({ hasText: nationalId });
    await expect(
      importedRow.getByText("Imported E2E Student")
    ).toBeVisible({ timeout: 30_000 });
  });

  test("admin sees the unassigned student in the roster", async ({ page }) => {
    await loginViaApi(page, "admin");
    await page.goto("/students");

    await expect(page.getByText("Student One")).toBeVisible();
    await expect(page.getByText("Student Three")).toBeVisible();
  });

  test("leaderboard ranks seeded students by score and excludes idle ones", async ({
    page,
  }) => {
    // Seed: current-week records give Student One the highest score
    // (achieved pages + present days * 5), Student Two a lower one, and
    // Student Three no activity at all.
    await loginViaApi(page, "admin");
    await page.goto("/leaderboard");

    const podium = page.locator("button:has(h3)");
    await expect(podium.first()).toBeVisible({ timeout: 60_000 });
    await expect(podium).toHaveCount(2);
    await expect(podium.nth(0)).toContainText("Student One");
    await expect(podium.nth(1)).toContainText("Student Two");
    await expect(page.getByText("Student Three")).toHaveCount(0);
  });

  test("admin creates, edits, and deletes a course", async ({ page }) => {
    // Unique names per run: the seed only clears its own fixture courses.
    const name = `دورة إ2ج ${Date.now()}`;
    const renamed = `${name} معدلة`;
    await loginViaApi(page, "admin");
    await page.goto("/courses");

    await page.getByRole("button", { name: "إضافة دورة جديدة" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("اسم الدورة").fill(name);
    await dialog.getByLabel("وصف الدورة").fill("وصف تجريبي");
    await dialog.getByRole("button", { name: "إضافة", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(name)).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: `تعديل الدورة ${name}` }).click();
    await dialog.getByLabel("اسم الدورة").fill(renamed);
    await dialog.getByRole("button", { name: "حفظ التعديلات", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(renamed)).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: `حذف الدورة ${renamed}` }).click();
    await dialog.getByRole("button", { name: "نعم، احذف", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(renamed)).toHaveCount(0, { timeout: 30_000 });
  });

  test("teacher initial download scopes local data to own ring only", async ({
    page,
  }) => {
    await loginViaApi(page, "teacher");
    // Banner absence = initial download AND save phases done.
    await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
      timeout: 90_000,
    });

    // Teacher One's ring holds exactly Student One; Student Two (another
    // teacher's) and Student Three (unassigned) must not be in the copy.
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
                q.onsuccess = () =>
                  resolve(q.result as Array<{ id: string }>);
                q.onerror = () => reject(q.error);
              },
            );
            db.close();
            return rows.map((r) => r.id);
          }),
        { timeout: 30_000 },
      )
      .toEqual([seededIds.student]);
  });

  test("student initial download scopes local data to self only", async ({
    page,
  }) => {
    await loginViaApi(page, "student");
    // Banner absence = initial download AND save phases done.
    await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
      timeout: 90_000,
    });

    // Stored-state scoping: the local students table holds exactly this
    // student — row-level security must hold in the offline copy too.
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
                q.onsuccess = () =>
                  resolve(q.result as Array<{ id: string }>);
                q.onerror = () => reject(q.error);
              },
            );
            db.close();
            return rows.map((r) => r.id);
          }),
        { timeout: 30_000 },
      )
      .toEqual([seededIds.student]);
  });
});
