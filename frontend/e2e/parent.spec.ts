import { expect, test, type APIRequestContext } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

async function parentToken(request: APIRequestContext) {
  const credentials = seededUsers.parent;
  const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
    data: { national_id: credentials.phone, password: credentials.password },
  });
  expect(login.ok()).toBe(true);
  const { data } = await login.json();
  return data.access as string;
}

test.describe("Parent multi-child access", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("parent API lists only linked children and is denied others", async ({
    request,
  }) => {
    const token = await parentToken(request);
    const headers = { Authorization: `Bearer ${token}` };

    const list = await request.get(`${apiBaseUrl}/api/students/`, { headers });
    expect(list.ok()).toBe(true);
    const students = (await list.json()).data as Array<{
      id: string;
      full_name: string;
    }>;
    const names = students.map((s) => s.full_name);
    expect(names).toContain("Student One");
    expect(names).toContain("Student Two");
    expect(names).not.toContain("Student Three");

    const own = await request.get(
      `${apiBaseUrl}/api/students/${seededIds.studentTwo}/`,
      { headers }
    );
    expect(own.ok()).toBe(true);

    const other = await request.get(
      `${apiBaseUrl}/api/students/${seededIds.unassignedStudent}/`,
      { headers }
    );
    expect(other.status()).toBe(403);

    const patchOther = await request.patch(
      `${apiBaseUrl}/api/students/${seededIds.unassignedStudent}/`,
      { headers, data: { full_name: "Hacked Name" } }
    );
    expect(patchOther.status()).toBe(403);
  });

  test("parent initial download scopes local data to linked children only", async ({
    page,
  }) => {
    await loginViaApi(page, "parent");
    // loginViaApi's متزامن wait proves dbUnlocked, not initial-download
    // completion (the badge intentionally does not track the download). The
    // InitialDownloadBanner unmounts only when the download AND save phases
    // are done, so its absence is the real completion signal.
    await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
      timeout: 90_000,
    });

    // Stored-state scoping: the local students table holds exactly the two
    // linked children after the initial download, no more.
    await expect
      .poll(
        async () => {
          const ids = await page.evaluate(async () => {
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
            return rows.map((r) => r.id).sort();
          });
          return ids;
        },
        { timeout: 30_000 },
      )
      .toEqual([seededIds.student, seededIds.studentTwo].sort());

    // App read path: a linked child's progress page resolves its header from
    // the local DB (getStudent), proving local queries work for this parent.
    await page.goto(`/progress/${seededIds.studentTwo}`);
    await expect(page.getByText("Student Two")).toBeVisible({
      timeout: 30_000,
    });

    // An unlinked child id must resolve to nothing locally: no name renders.
    await page.goto(`/progress/${seededIds.unassignedStudent}`);
    await page.waitForTimeout(3_000); // let any local read settle
    await expect(page.getByText("Student Three")).toHaveCount(0);
  });

  test("parent signs in and reaches the dashboard", async ({ page }) => {
    await loginViaApi(page, "parent");
    await expect(page).toHaveURL("/");
    // The offline-session banner must not appear for a normal online login.
    await expect(page.getByText("هذه جلسة دون اتصال")).toHaveCount(0);
  });
});
