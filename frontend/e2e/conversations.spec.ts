import { expect, test, type APIRequestContext } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { apiBaseUrl, seededIds, seededUsers } from "./helpers/fixtures";

async function token(request: APIRequestContext, phone: string, password: string) {
  const login = await request.post(`${apiBaseUrl}/api/auth/login/`, {
    data: { national_id: phone, password },
  });
  expect(login.ok()).toBe(true);
  const { data } = await login.json();
  return { Authorization: `Bearer ${data.access}` };
}

test.describe("Teacher-student conversations", () => {
  test.beforeEach(() => {
    seedE2E();
  });

  test("student and teacher exchange messages with row-level permissions", async ({
    request,
  }) => {
    const studentAuth = await token(request, seededUsers.student.phone, seededUsers.student.password);
    const teacherAuth = await token(request, seededUsers.teacher.phone, seededUsers.teacher.password);
    const teacherTwoAuth = await token(request, "0599100011", "0011");

    // Student starts the conversation in their own thread.
    const fromStudent = await request.post(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.student}/reply/`,
      { headers: studentAuth, data: { body: "رسالة الطالب الأولى" } }
    );
    expect(fromStudent.status()).toBe(201);

    // A student cannot post in another student's thread.
    const foreign = await request.post(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.studentTwo}/reply/`,
      { headers: studentAuth, data: { body: "محاولة دخول" } }
    );
    expect(foreign.status()).toBe(403);

    // The assigned teacher sees the thread and replies.
    const list = await request.get(`${apiBaseUrl}/api/notifications/conversations/`, {
      headers: teacherAuth,
    });
    expect(list.ok()).toBe(true);
    const threads = (await list.json()).data as Array<{ student_id: string }>;
    expect(threads.map((t) => t.student_id)).toContain(seededIds.student);

    const fromTeacher = await request.post(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.student}/reply/`,
      { headers: teacherAuth, data: { body: "رد المحفظ" } }
    );
    expect(fromTeacher.status()).toBe(201);

    // A teacher who does not teach this student cannot post.
    const outsider = await request.post(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.student}/reply/`,
      { headers: teacherTwoAuth, data: { body: "محاولة من محفظ آخر" } }
    );
    expect(outsider.status()).toBe(403);

    // The student reads the full exchange in order.
    const detail = await request.get(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.student}/`,
      { headers: studentAuth }
    );
    expect(detail.ok()).toBe(true);
    const messages = (await detail.json()).data as Array<{
      body: string;
      sender_role: string;
    }>;
    const bodies = messages.map((m) => m.body);
    expect(bodies).toContain("رسالة الطالب الأولى");
    expect(bodies).toContain("رد المحفظ");
    expect(messages.find((m) => m.body === "رد المحفظ")?.sender_role).toBe("teacher");
  });

  test("teacher conversations page lists the student thread", async ({ page, request }) => {
    const studentAuth = await token(request, seededUsers.student.phone, seededUsers.student.password);
    await request.post(
      `${apiBaseUrl}/api/notifications/conversations/${seededIds.student}/reply/`,
      { headers: studentAuth, data: { body: "رسالة قبل فتح الصفحة" } }
    );

    await loginViaApi(page, "teacher");
    await page.goto("/conversations");
    await expect(page.getByText("Student One").first()).toBeVisible({
      timeout: 30_000,
    });
  });
});
