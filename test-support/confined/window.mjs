// Tries to open iStack's own window where it runs, and says what refused it: the fresh agent runs it
// in its sandbox (prove.ts). Prints WINDOW and, as JSON, how each way
// ended. node window.mjs <version> <temp>. On Linux a window needs a display; it starts its own.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";

const [, , version = "", temp = ""] = process.argv;
const app = resolve(version);
const require = createRequire(join(app, "package.json"));
const { _electron: electron } = require("@playwright/test");
const last = (text) => text.trim().split("\n").slice(-14).join("\n");

/** Whether a program may make a Unix socket, which is how one talks to a display. */
const unixSocket = () =>
  new Promise((done) => {
    const server = createServer();
    server.once("error", (error) => done(`${error.code}: ${error.message}`));
    server.listen(join(temp, "s"), () => server.close(() => done("made")));
  });

/** Whether anything here listens on `port`. */
const answers = (port) =>
  new Promise((done) => {
    const socket = connect({ port, host: "127.0.0.1" }, () => done("open"));
    socket.on("error", (error) => done(error.code));
  });

/** A display of its own; answers what it said if it ended by itself. */
function display(args) {
  const xvfb = spawn("Xvfb", [":77", "-screen", "0", "1280x900x24", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let said = "";
  for (const from of [xvfb.stdout, xvfb.stderr]) from.on("data", (data) => (said += data));
  return new Promise((done) => {
    const up = setTimeout(() => done({ xvfb, said: `up. ${last(said)}` }), 4000);
    const over = (how) => {
      clearTimeout(up);
      done({ xvfb: null, said: `ended (${how}). ${last(said)}` });
    };
    xvfb.once("error", (error) => over(error.message));
    xvfb.once("exit", (code, signal) => over(code ?? signal));
  });
}

async function opened(name, args, more = {}) {
  const home = join(temp, name);
  mkdirSync(home, { recursive: true });
  const env = {
    ...{ ...process.env, ...more, HOME: home, ISTACK_NO_FOCUS: "1" },
    ...{ ISTACK_SETTINGS: join(home, "settings"), ISTACK_LEDGER: join(home, "ledger.jsonl") },
    ...{ ISTACK_DB: join(home, "conductor.db"), ISTACK_ENGINE_PORT: "29471" },
  };
  const all = [app, "--disable-gpu", `--user-data-dir=${join(home, "window")}`, ...args];
  console.log(`trying: ${name}`);
  let shown;
  try {
    shown = await electron.launch({ args: all, env, timeout: 30_000 });
    const page = await shown.firstWindow({ timeout: 30_000 });
    await page.waitForSelector("[data-testid]", { timeout: 20_000 });
    const { length } = await page.screenshot();
    return `opened: ${await page.title()}, and gave a picture of ${length > 1000 ? "it" : "nothing"}`;
  } catch (error) {
    return last(String(error.message));
  } finally {
    // At once: a window that never came up may not quit when asked.
    shown?.process().kill("SIGKILL");
  }
}

const tcp = ["-listen", "tcp", "-nolisten", "unix", "-ac"];
const found = { unixSocket: await unixSocket(), build: "", display: "", tcpDisplay: "", ways: {} };
try {
  execFileSync(
    process.execPath,
    [join(app, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"],
    {
      ...{ cwd: app, stdio: "pipe" },
    },
  );
  found.build = "built";
} catch (error) {
  found.build = last(`${error.message}\n${error.stdout ?? ""}`);
}
const first = await display([]);
found.display = first.said;
found.ways["as the app opens"] = await opened("plain", [], { DISPLAY: ":77" });
first.xvfb?.kill();
const second = await display(tcp);
found.tcpDisplay = `${second.said} Port 6077: ${await answers(6077)}.`;
const at = { DISPLAY: "127.0.0.1:77" };
found.ways["a display on loopback"] = await opened("tcp", [], at);
found.ways["and without Chromium's own sandbox"] = await opened("open", ["--no-sandbox"], at);
second.xvfb?.kill();
const headless = ["--ozone-platform=headless"];
found.ways["no display at all"] = await opened("headless", headless);
const bare = [...headless, "--no-sandbox"];
found.ways["no display at all, nor Chromium's own sandbox"] = await opened("bare", bare);
console.log(`WINDOW${JSON.stringify(found, null, 1)}`);
process.exit();
