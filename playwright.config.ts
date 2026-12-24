import { defineConfig } from "@playwright/test";

// Each test launches its own Electron app and engine on a free port, so they don't share state.
export default defineConfig({
  testDir: "e2e",
  // One temp folder for the whole run, as the unit tests have (vitest.config.ts).
  globalSetup: "./test-support/run-temp.ts",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  outputDir: "test-results",
});
