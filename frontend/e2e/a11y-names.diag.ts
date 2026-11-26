import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { seededIds } from "./helpers/fixtures";

const backendDir = path.resolve(__dirname, "../../backend");

function enrollStudentTwoInTeacherCourse() {
  execFileSync(
    "python3",
    [
      "manage.py",
      "shell",
      "-c",
      "from courses.models import StudentCourse; "
        + "from students.models import Student; "
        + "StudentCourse.objects.get_or_create("
        + "student_id='44444444-4444-4444-8444-444444444444', "
        + "course_id='88888888-8888-4888-8888-888888888888'); "
        + "Student.objects.filter(id='44444444-4444-4444-8444-444444444444')"
        + ".update(teacher_id='11111111-1111-4111-8111-111111111111')",
    ],
    { cwd: backendDir, stdio: "ignore" }
  );
}

/**
 * Runtime accessible-name validation for the label-association audit.
 * Dumps every form control on the page with its RESOLVED accessible name
 * (labels[], aria-label, aria-labelledby chain, or content), so static
 * candidates from the grep audit are confirmed or cleared against what a
 * screen reader actually computes. Also asserts the ProgressForm fixes:
 * the four controls are now getByLabel-addressable and the two former
 * button-group <label>s expose group semantics.
 */

async function dumpNames(scope: import("@playwright/test").Locator, label: string) {
  const names = await scope.evaluate((root) => {
    const accName = (el: Element): string => {
      const by = el.getAttribute("aria-labelledby");
      if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" ").trim();
      const aria = el.getAttribute("aria-label");
      if (aria) return aria.trim();
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length) return Array.from(labels).map((l) => l.textContent?.trim() ?? "").join(" ").trim();
      return ""; // input/select/textarea have no valid content-derived name
    };
    return Array.from(root.querySelectorAll("input, select, textarea")).map((el) => ({
      tag: el.tagName.toLowerCase(), type: el.getAttribute("type") ?? "",
      visible: (el as HTMLElement).offsetParent !== null, name: accName(el),
    }));
  });
  const un = names.filter((c) => !c.name);
  console.log(`[a11y] ${label}: ${names.length} controls, unnamed: ${un.length}`);
  for (const c of un) console.log("UNNAMED", JSON.stringify(c));
  return un.length;
}

test("accessible names: progress form + attendance row", async ({ page }) => {
  test.setTimeout(120_000);
  await seedE2E();
  enrollStudentTwoInTeacherCourse();
  await loginViaApi(page, "teacher");
  // The badge proves DB unlock only; local-reading pages need the initial
  // download finished (InitialDownloadBanner unmounts after download+save).
  await expect(page.getByText("جاري تجهيز الوضع المحلي")).toHaveCount(0, {
    timeout: 90_000,
  });

  const dumpNames = (scope: string) =>
    page.evaluate((sel) => {
      const root = document.querySelector(sel) ?? document.body;
      const accName = (el: Element): string => {
        const by = el.getAttribute("aria-labelledby");
        if (by) {
          return by
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
            .join(" ")
            .trim();
        }
        const aria = el.getAttribute("aria-label");
        if (aria) return aria.trim();
        const labels = (el as HTMLInputElement).labels;
        if (labels && labels.length)
          return Array.from(labels)
            .map((l) => l.textContent?.trim() ?? "")
            .join(" ")
            .trim();
        return (el.textContent ?? "").trim().slice(0, 40);
      };
      return Array.from(
        root.querySelectorAll("input, select, textarea, button, [role='group']")
      ).map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") ?? "",
        role: el.getAttribute("role") ?? "",
        placeholder: el.getAttribute("placeholder") ?? "",
        name: accName(el),
      }));
    }, scope);

  await page.goto(`/progress/${seededIds.student}`);
  const form = page.locator("form");
  await expect(form.getByRole("button", { name: "حفظ التقدم" })).toBeVisible();

  const progressNames = await dumpNames("form");
  console.log("[a11y] progress form controls:");
  for (const c of progressNames) console.log(JSON.stringify(c));

  // The four fixed associations are getByLabel-addressable.
  await expect(form.getByLabel(/الجزء/)).toBeVisible();
  await expect(form.getByLabel("من آية")).toBeVisible();
  await expect(form.getByLabel("إلى آية")).toBeVisible();
  await expect(form.getByLabel(/ملاحظة/)).toBeVisible();

  // Group semantics: segmented toggle exposes role=group with the label text.
  const group = form.getByRole("group", { name: /نوع التقدم/ });
  await expect(group).toBeVisible();
  await expect(group.getByRole("button", { name: "حفظ", exact: true })).toBeVisible();

  // Surah dropdown button carries both the field label and its own value.
  const surahBtn = form.getByRole("button", { name: /اختر السورة/ });
  await expect(surahBtn).toBeVisible();
  const surahName = await surahBtn.evaluate((el) => {
    const by = el.getAttribute("aria-labelledby") ?? "";
    return by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .join(" ");
  });
  expect(surahName).toContain("السورة");
  expect(surahName).toContain("اختر السورة");

  await form.screenshot({ path: "/downloads/a11y-progress-form.png" });

  // Representative second form: attendance rows (largest static-candidate count).
  await page.goto("/attendance");
  await expect(page.getByRole("button", { name: "حفظ الكل" })).toBeVisible({
    timeout: 30_000,
  });
  // Date input now associated (was the one runtime-confirmed unnamed control).
  await expect(page.getByLabel("التاريخ")).toBeVisible();
  // Expand BOTH student rows (two students enrolled above) to prove
  // per-row id uniqueness at runtime, not by construction argument.
  await expect(page.getByRole("button", { name: "تفاصيل الحفظ" })).toHaveCount(2);
  for (const btn of await page.getByRole("button", { name: "تفاصيل الحفظ" }).all()) {
    await btn.click();
  }
  await expect(page.getByText("تسجيل التسميع والحفظ الجديد")).toHaveCount(2);
  const attNames = await dumpNames("main");
  const unnamed = attNames.filter(
    (c) => !c.name && (c.tag === "input" || c.tag === "select" || c.tag === "textarea")
  );
  console.log(`[a11y] attendance row controls: ${attNames.length}, unnamed: ${unnamed.length}`);
  for (const c of unnamed.slice(0, 10)) console.log("UNNAMED", JSON.stringify(c));
  expect(unnamed).toHaveLength(0);
  // Runtime two-row uniqueness: both surah inputs carry their own student id,
  // and no duplicate id exists anywhere on the page.
  const surahIds = await page.locator('input[id^="att-"][id$="-surah"]').all();
  const idValues = await Promise.all(surahIds.map((l) => l.getAttribute("id")));
  // 2 rows x 3 surah fields (memorization, review, next-day): all distinct.
  expect(idValues.length).toBe(6);
  expect(new Set(idValues).size).toBe(6);
  expect(idValues).toContain(`att-${seededIds.student}-surah`);
  expect(idValues).toContain("att-44444444-4444-4444-8444-444444444444-surah");
  const dupIds = await page.evaluate(() => {
    const seen = new Map<string, number>();
    document.querySelectorAll("[id]").forEach((el) => {
      seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    });
    return [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  });
  expect(dupIds).toHaveLength(0);
  // Capture the whole expanded card (page-level fullPage misses the
  // scrollable main container).
  const card = page
    .locator("div.shadow-sm.overflow-hidden", { hasText: "تسجيل التسميع والحفظ الجديد" })
    .first();
  await page.setViewportSize({ width: 1400, height: 3200 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/downloads/a11y-attendance-full.png" });
  // StudentModals batch: controls carry aria-label (static label sibling is
  // redundant). Verify resolved names at runtime in the edit dialog.
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(String((e && e.message) || e).slice(0, 400)));
  await page.goto("/students");
  await page.waitForTimeout(3000);
  const crashCount = await page.getByText("حدث خطأ غير متوقع").count();
  console.log("[a11y] students page crash boundary:", crashCount, "url:", page.url());
  console.log("[a11y] pageerrors:", JSON.stringify(pageErrors));
  await page.getByRole("button", { name: "تعديل" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toBeVisible();
  const modalNames = await dialog.evaluate((root) => {
    const accName = (el: Element): string => {
      const by = el.getAttribute("aria-labelledby");
      if (by)
        return by
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim();
      const aria = el.getAttribute("aria-label");
      if (aria) return aria.trim();
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length)
        return Array.from(labels)
          .map((l) => l.textContent?.trim() ?? "")
          .join(" ")
          .trim();
      return (el.textContent ?? "").trim().slice(0, 40);
    };
    return Array.from(
      root.querySelectorAll("input, select, textarea, button")
    ).map((el) => ({
      tag: el.tagName.toLowerCase(),
      visible: (el as HTMLElement).offsetParent !== null,
      name: accName(el),
    }));
  });
  const modalUnnamed = modalNames.filter(
    (c) => !c.name && (c.tag === "input" || c.tag === "select" || c.tag === "textarea")
  );
  console.log(
    `[a11y] edit-student dialog controls: ${modalNames.length} total, `
      + `${modalNames.filter((c) => c.visible).length} css-visible, unnamed: ${modalUnnamed.length}`
  );
  for (const c of modalUnnamed.slice(0, 10)) console.log("UNNAMED", JSON.stringify(c));
  expect(modalUnnamed).toHaveLength(0);
  // Two-shot dialog capture: top, then scrolled to bottom (no DOM mutation).
  await dialog.screenshot({ path: "/downloads/a11y-student-modal.png" });
  await dialog.evaluate((el) => {
    const sc = el.querySelector("[class*=overflow]") || el;
    sc.scrollTop = sc.scrollHeight;
  });
  await dialog.screenshot({ path: "/downloads/a11y-student-modal-bottom.png" });
  await page.keyboard.press("Escape");
});

test("accessible names: edit-teacher dialog (admin)", async ({ page }) => {
  // TeacherModals runtime audit (static scan false-positived on `=>` in JSX
  // attrs; verify resolved names in the edit dialog instead).
  await loginViaApi(page, "admin");
  await page.goto(`/teachers/${seededIds.teacher}`);
  await page.getByRole("button", { name: "تعديل" }).first().click();
  const tDialog = page.getByRole("dialog");
  await expect(tDialog).toHaveCount(1);
  await expect(tDialog).toBeVisible();
  const tNames = await tDialog.evaluate((root) => {
    const accName = (el: Element): string => {
      const by = el.getAttribute("aria-labelledby");
      if (by)
        return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" ").trim();
      const aria = el.getAttribute("aria-label");
      if (aria) return aria.trim();
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length)
        return Array.from(labels).map((l) => l.textContent?.trim() ?? "").join(" ").trim();
      return (el.textContent ?? "").trim().slice(0, 40);
    };
    return Array.from(root.querySelectorAll("input, select, textarea, button")).map((el) => ({
      tag: el.tagName.toLowerCase(),
      visible: (el as HTMLElement).offsetParent !== null,
      name: accName(el),
    }));
  });
  const tUnnamed = tNames.filter((c) => !c.name && (c.tag === "input" || c.tag === "select" || c.tag === "textarea"));
  console.log(`[a11y] edit-teacher dialog controls: ${tNames.length} total, ${tNames.filter((c) => c.visible).length} css-visible, unnamed: ${tUnnamed.length}`);
  for (const c of tUnnamed.slice(0, 10)) console.log("UNNAMED", JSON.stringify(c));
  expect(tUnnamed).toHaveLength(0);
  await tDialog.screenshot({ path: "/downloads/a11y-teacher-modal.png" });
  await tDialog.evaluate((el) => {
    const sc = el.querySelector("[class*=overflow]") || el;
    sc.scrollTop = sc.scrollHeight;
  });
  await tDialog.screenshot({ path: "/downloads/a11y-teacher-modal-bottom.png" });
});

test("accessible names: remaining static candidates (batch 5)", async ({ page }) => {
  await loginViaApi(page, "admin");
  // EvaluationCreateModal
  await page.goto(`/teachers/${seededIds.teacher}`);
  await page.getByRole("button", { name: "جدولة اختبار" }).first().click();
  const evalDialog = page.getByRole("dialog");
  await expect(evalDialog).toBeVisible({ timeout: 8000 });
  await dumpNames(evalDialog, "evaluation-create dialog");
  await page.keyboard.press("Escape");
  // register page
  await page.goto("/students/register");
  await page.waitForTimeout(1500);
  await dumpNames(page.locator("main"), "students/register page");
  // plans page month filter
  await page.goto("/plans");
  await page.waitForTimeout(1200);
  await dumpNames(page.locator("main"), "plans page");
  // attendance page teacher filter (admin view)
  await page.goto("/attendance");
  await page.waitForTimeout(1200);
  const attendanceUnnamed = await dumpNames(page.locator("main"), "attendance page (admin)");
  expect(attendanceUnnamed).toBe(0);
});

test("accessible names: register page + student modal conditional fields (batch 6)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await loginViaApi(page, "admin");
  // Register page: full render, then optional sections expanded.
  await page.goto("/students/register");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "/downloads/a11y-register-top.png" });
  await dumpNames(page.locator("main"), "register page (initial)");
  await expect(page.getByLabel("اسم الشيخ:")).toBeVisible();
  await page.getByRole("button", { name: /إضافة بيانات تفصيلية/ }).click();
  await page.waitForTimeout(600);
  await dumpNames(page.locator("main"), "register page (optional expanded)");
  await expect(page.getByLabel("الصف الدراسي:")).toBeVisible();
  await expect(page.getByLabel("نوع الحساب:")).toBeVisible();
  await expect(page.getByRole("group", { name: "الدورات السابقة:" })).toBeVisible();
  await page.screenshot({ path: "/downloads/a11y-register-expanded.png" });
  // Lower sections in viewport: scroll the optional-selects area into view.
  await page.getByLabel("الصف الدراسي:").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/downloads/a11y-register-lower.png" });

  // Evaluation dialog + plans filter: post-fix visual evidence, normal viewport.
  await page.goto(`/teachers/${seededIds.teacher}`);
  await page.getByRole("button", { name: "جدولة اختبار" }).first().click();
  const evalDialog = page.getByRole("dialog");
  await expect(evalDialog).toBeVisible({ timeout: 8000 });
  await expect(evalDialog.getByLabel("عنوان الاختبار")).toBeVisible();
  await expect(evalDialog.getByLabel(/نطاق السور/)).toBeVisible();
  await expect(evalDialog.getByLabel("شهر الاختبار")).toBeVisible();
  await page.screenshot({ path: "/downloads/a11y-eval-dialog.png" });
  await page.keyboard.press("Escape");
  await page.goto("/plans");
  await expect(page.getByLabel("فلترة بالشهر")).toBeVisible({ timeout: 8000 });
  await page.screenshot({ path: "/downloads/a11y-plans-filter.png" });

  // Edit-student dialog: expand the two checkbox groups' "other" fields.
  await page.goto("/students");
  await page.waitForTimeout(2000);
  await page.getByRole("button", { name: "تعديل" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 8000 });
  await expect(dialog.getByRole("group", { name: "الحالة الصحية" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "المهارات والاهتمامات" })).toBeVisible();
  await dialog.getByRole("group", { name: "الحالة الصحية" }).getByRole("checkbox", { name: "أخرى" }).check();
  await expect(dialog.getByLabel("تفاصيل الحالة الصحية")).toBeVisible();
  await dialog.getByRole("group", { name: "المهارات والاهتمامات" }).getByRole("checkbox", { name: "أخرى" }).check();
  const skillsOther = dialog.getByLabel("تفاصيل المهارات الأخرى");
  await expect(skillsOther).toBeVisible();
  await page.screenshot({ path: "/downloads/a11y-student-modal-conditional.png" });
  // Not permanently obstructed by the sticky footer: the field must scroll
  // into view, take focus and accept input.
  await skillsOther.scrollIntoViewIfNeeded();
  await skillsOther.click();
  await skillsOther.fill("خطاطة ورياضيات");
  await expect(skillsOther).toHaveValue("خطاطة ورياضيات");
  await page.screenshot({ path: "/downloads/a11y-student-modal-conditional-scrolled.png" });
});
