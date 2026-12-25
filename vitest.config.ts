import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // One temp folder for the whole run, deleted as it ends: a test needn't clean up after itself.
    globalSetup: join(import.meta.dirname, "test-support/run-temp.ts"),
    include: ["engine/test/**/*.test.ts", "app/test/**/*.test.ts", "ci/test/**/*.test.ts"],
    // Many tests run a real engine and real git, for 4 to 7 seconds on GitHub's machines: at Vitest's own 5 a slow
    // one failed now and then. A test about speed measures the time itself, and never leans on these.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Tests spawn `node` on the engine's TypeScript sources (the CLIs, the engine). Each fresh
    // process loads the type stripper and strips every module again: over half its start-up CPU.
    // Node's compile cache keeps the result between processes (a changed file misses it), so a
    // busy machine doesn't push those tests past their timeout.
    // https://nodejs.org/api/module.html#module-compile-cache
    env: {
      NODE_COMPILE_CACHE: join(tmpdir(), "istack-test-compile-cache"),
      // The fake GitHub's one repo, which goes by iStack's own rules but where a test says otherwise.
      ISTACK_OWN_REPO: "owner/repo",
    },
  },
});
