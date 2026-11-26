import { defineConfig } from "@playwright/test";

import baseConfig from "./playwright.config";

/**
 * Diagnostic runs only: picks up e2e/*.diag.ts, never matched by the main
 * suite (default testMatch is *.spec.ts), so the discovery count is
 * unaffected. Servers are started manually and reused across invocations so
 * each run gets a fresh browser (true cold start) without a rebuild.
 */
export default defineConfig({
  ...baseConfig,
  testMatch: /.*\.(diag|spec)\.ts/,
  webServer: [],
});
