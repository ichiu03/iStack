import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.test.{ts,tsx}"],
    allowOnly: false,
    expect: { requireAssertions: true },
  },
});
