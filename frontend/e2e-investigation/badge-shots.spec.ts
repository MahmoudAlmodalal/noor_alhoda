import { expect, test } from "@playwright/test";

import { loginViaUi } from "../e2e/helpers/auth";

/**
 * Visual evidence capture for the readiness-badge fix (15d2368):
 *  - "جارٍ التحضير…" while the encrypted DB session is still locked
 *  - "متزامن" after unlock
 * The crypto stretch widens the preparing window so the first state is
 * capturable; it is test-side instrumentation only.
 * Saves screenshots to /downloads for review; not an assertion board test.
 */

test("capture badge states: preparing while locked, synced after unlock", async ({
  page,
}) => {
  test.setTimeout(180_000);

  await page.addInitScript(() => {
    const proto = Object.getPrototypeOf(crypto.subtle) as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    for (const name of ["deriveBits", "deriveKey"]) {
      const orig = proto[name];
      proto[name] = async function (this: unknown, ...args: unknown[]) {
        await new Promise((r) => setTimeout(r, 2_000));
        return orig.apply(this, args);
      };
    }
  });

  await loginViaUi(page, "teacher");
  await expect(page).toHaveURL(/\/$/);

  const preparing = page.getByRole("button", { name: "جارٍ التحضير…" });
  await expect(preparing).toBeVisible({ timeout: 30_000 });
  // Tie the visual state to the actual lock state at capture time.
  expect(await page.evaluate(() => sessionStorage.getItem("_dbk"))).toBeNull();
  await page.screenshot({ path: "/downloads/badge-preparing.png" });

  const synced = page.getByRole("button", { name: "متزامن" });
  await expect(synced).toBeVisible({ timeout: 120_000 });
  expect(
    await page.evaluate(() => sessionStorage.getItem("_dbk")),
  ).not.toBeNull();
  await page.screenshot({ path: "/downloads/badge-synced.png" });
});
