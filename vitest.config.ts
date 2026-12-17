import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["engine/test/**/*.test.ts", "app/test/**/*.test.ts", "ci/test/**/*.test.ts"] },
});
