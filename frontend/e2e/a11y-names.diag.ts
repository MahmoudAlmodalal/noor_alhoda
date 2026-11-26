import { expect, test } from "@playwright/test";

import { loginViaApi } from "./helpers/auth";
import { seedE2E } from "./helpers/backend";
import { seededIds } from "./helpers/fixtures";

/**
 * Runtime accessible-name validation for the label-association audit.
 * Dumps every form control on the page with its RESOLVED accessible name
 * (labels[], aria-label, aria-labelledby chain, or content), so static
 * candidates from the grep audit are confirmed or cleared against what a
 * screen reader actually computes. Also asserts the ProgressForm fixes:
 * the four controls are now getByLabel-addressable and the two former
 * button-group <label>s expose group semantics.
 */
test("accessible names: progress form + attendance row", async ({ page }) => {
  test.setTimeout(120_000);
  await seedE2E();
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
  // Expand the first student row to expose the recitation fields.
  await page.getByRole("button", { name: "تفاصيل الحفظ" }).first().click();
  await expect(page.getByText("تسجيل التسميع والحفظ الجديد").first()).toBeVisible();
  const attNames = await dumpNames("main");
  const unnamed = attNames.filter(
    (c) => !c.name && (c.tag === "input" || c.tag === "select" || c.tag === "textarea")
  );
  console.log(`[a11y] attendance row controls: ${attNames.length}, unnamed: ${unnamed.length}`);
  for (const c of unnamed.slice(0, 10)) console.log("UNNAMED", JSON.stringify(c));
  expect(unnamed).toHaveLength(0);
  await page.screenshot({ path: "/downloads/a11y-attendance-row.png", fullPage: true });
});
