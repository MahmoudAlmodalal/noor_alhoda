import { defineConfig } from "@playwright/test";

import base from "./playwright.config";

// Dedicated investigation board: reproduces suspected app bugs under
// instrumentation without affecting the main e2e board's green/red state.
// Run with: PLAYWRIGHT_PROD=1 npx playwright test --config=playwright.investigation.config.ts
export default defineConfig({
  ...base,
  testDir: "./e2e-investigation",
});
