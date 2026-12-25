// The program that opens a version's app on sample data (test-support/practice.ts), run as "Try it" runs it on a
// pretend version: its app is a program of the test's, which asks for its data as the window does. No Electron.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "../..");
const real = (file: string) => JSON.stringify(pathToFileURL(join(REPO, file)).href);

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "istack-practice-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** The version's own pretend Alfred, with only him to ask: no engine is built for these tests. */
const ALFRED = `
import { createServer } from "node:http";
import { draft, FakeAlfred } from ${real("test-support/alfred-bridge-fake.ts")};
import { engineEnv, runWorld } from ${real("test-support/worker-fake.ts")};
export { draft };
export async function alfredWorld() {
  const alfred = new FakeAlfred();
  const server = createServer(async (_, res) => res.end(JSON.stringify(await alfred.alfred())));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const env = engineEnv(await runWorld(), server.address().port);
  const close = () => new Promise((done) => { server.closeAllConnections(); server.close(done); });
  return { alfred, repo: "octo/demo", env, close };
}`;

/** Opens a version whose app is `app`; answers what the program said to its parent, and how it ended. */
async function opened(app: string) {
  const own = { "test-support/alfred-bridge-fake.ts": ALFRED, "package.json": "{}" };
  const same = [
    ...["worker-fake", "github-fake", "pr-fake", "window-gh-cli", "window-seed"].map(
      (name) => `test-support/${name}.ts`,
    ),
    "engine/src/conductor/store.ts",
  ].map((file) => [file, `export * from ${real(file)};`]);
  const electron = join(root, "app");
  const files: Record<string, string> = {
    ...{ ...own, ...Object.fromEntries(same) },
    "node_modules/electron/index.js": `module.exports = ${JSON.stringify(electron)};`,
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }
  const asks =
    'const asks = () => fetch("http://127.0.0.1:" + process.env.ISTACK_ENGINE_PORT + "/alfred");';
  await writeFile(electron, `#!${process.execPath}\n${asks}\n${app}`, { mode: 0o755 });
  const practice = join(REPO, "test-support/practice.ts");
  const env = { ...process.env, TMPDIR: root };
  const stdio = ["ignore", "pipe", "inherit", "ipc"] as const;
  const child = spawn(process.execPath, [practice, root, "midnight"], { env, stdio: [...stdio] });
  const said: unknown[] = [];
  child.on("message", (one) => said.push(one));
  let printed = "";
  child.stdout?.on("data", (part) => {
    printed += part;
  });
  const [code] = await once(child, "close");
  return { said, code, printed };
}

it("says that the app is open once its window asks for its data, and ends well when it is closed", async () => {
  expect(await opened("asks().then(asks);")).toEqual({
    said: ["open"],
    code: 0,
    printed: "closed (0)\n",
  });
});

it("never says that an app is open that ends before it has a window", async () => {
  const { said, code, printed } = await opened("process.exit(3);");
  expect(said).toEqual([]);
  expect([code, printed]).toEqual([3, "closed (3)\n"]);
});

it("doesn't end well when what ended the app wasn't its window being closed", async () => {
  const { said, code, printed } = await opened(
    `asks().then(() => process.kill(process.pid, "SIGKILL"));`,
  );
  expect(said).toEqual(["open"]);
  expect([code, printed]).toEqual([1, "closed (SIGKILL)\n"]);
});
