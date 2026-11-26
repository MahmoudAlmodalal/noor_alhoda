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

  test("parent signs in and reaches the dashboard", async ({ page }) => {
    await loginViaApi(page, "parent");
    await expect(page).toHaveURL("/");
    // The offline-session banner must not appear for a normal online login.
    await expect(page.getByText("هذه جلسة دون اتصال")).toHaveCount(0);
  });
});
