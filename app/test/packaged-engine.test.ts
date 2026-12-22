// The e2e tests' way to the engine inside a packaged app (e2e/packaged-engine.ts), on a made-up app.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

it("runs the packaged engine on the app's own binary, as Node", async () => {
  const app = join(await mkdtemp(join(tmpdir(), "istack-packaged-")), "iStack.app");
  onTestFinished(() => rm(join(app, ".."), { recursive: true }));
  await mkdir(join(app, "Contents/MacOS"), { recursive: true });
  const says = '#!/bin/sh\necho "$$ $ELECTRON_RUN_AS_NODE $1"\n';
  await writeFile(join(app, "Contents/MacOS/iStack"), says, { mode: 0o755 });
  const entry = join(import.meta.dirname, "../../e2e/packaged-engine.ts");
  const env = { ...process.env, ISTACK_APP: app };
  const { pid, stdout } = spawnSync(process.execPath, [entry], { env, encoding: "utf8" });
  // The same process, so stopping it stops the engine.
  const main = join(app, "Contents/Resources/app.asar/dist/engine/src/main.js");
  expect(stdout).toBe(`${pid} 1 ${main}\n`);
});
