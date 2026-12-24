// Whether Playwright's headless browser runs on a Mac behind the lock the engine opens a worker's app with
// (proof-desk.ts), as that lock is, and behind the same lock narrowed to the app's own port. Run it on a Mac
// from a checkout with its packages:
//
//   node test-support/shown/browser-mac.ts
//
// It downloads that browser, and what it makes is in one folder of its own, which goes at the end. When the
// browser is refused something, it prints what the system says it refused.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runEnv } from "../../engine/src/conductor/claude-worker.ts";
import { type LockPlaces, locked } from "../../engine/src/try/lock.ts";
import { freePort } from "../helpers.ts";

if (process.platform !== "darwin") throw new Error("This proof is for a Mac.");
const root = mkdtempSync(join(homedir(), "istack-browser-"));
const [room, app, tools] = ["room", "app", "tools"].map((name) => join(root, name)) as [
  string,
  string,
  string,
];
for (const dir of [room, join(room, "tmp"), tools]) mkdirSync(dir);
cpSync(join(import.meta.dirname, "web-app"), app, { recursive: true });

const require = createRequire(createRequire(import.meta.url).resolve("@playwright/test"));
const inPlaywright = createRequire(require.resolve("playwright/package.json"));
const playwright = join(tools, "playwright-core");
const from = dirname(inPlaywright.resolve("playwright-core/package.json"));
cpSync(from, playwright, { recursive: true, dereference: true });
const { browsers } = JSON.parse(readFileSync(join(playwright, "browsers.json"), "utf8")) as {
  browsers: { name: string; browserVersion: string }[];
};
const { browserVersion } = browsers.find(({ name }) => name === "chromium-headless-shell") ?? {};
const kinds = ["mac-arm64", "linux64"].map((kind) => [kind, `chrome-headless-shell-${kind}`]);
for (const [kind, name] of kinds) {
  const url = `https://cdn.playwright.dev/builds/cft/${browserVersion}/${kind}/${name}.zip`;
  const got = await fetch(url);
  if (!got.ok) throw new Error(`${url}: ${got.status}`);
  const zip = Buffer.from(await got.arrayBuffer());
  const hash = createHash("sha256").update(zip).digest("hex");
  console.log(`${name} ${browserVersion}: ${zip.length} bytes, sha256 ${hash}`);
  if (kind === "mac-arm64") writeFileSync(join(tools, "browser.zip"), zip);
}
execFileSync("/usr/bin/unzip", ["-q", join(tools, "browser.zip"), "-d", tools]);
const browser = join(tools, "chrome-headless-shell-mac-arm64", "chrome-headless-shell");
console.log(
  `unpacked: ${execFileSync("/usr/bin/du", ["-sh", dirname(browser)], { encoding: "utf8" })}`,
);

const other = createServer((_, response) => response.end("another run's")).listen(0, "127.0.0.1");
await once(other, "listening");
const port = await freePort();
const probe = join(tools, "browser-probe.mjs");
cpSync(join(import.meta.dirname, "browser-probe.mjs"), probe);
const words = [playwright, browser, app, `${port}`, `${(other.address() as AddressInfo).port}`];
const command = [process.execPath, probe, ...words];
const env: NodeJS.ProcessEnv = {
  ...runEnv(process.env, room, room, "probe"),
  TMPDIR: join(room, "tmp"),
  HOME: room,
};
const places: LockPlaces = {
  ...{ env: { ...process.env, PATH: env.PATH }, own: [room], fixed: [app, tools], local: true },
};

const failed: string[] = [];
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failed.push(what);
};
const WORKS = ["the browser starts", "the page opens", "a click changes it", "a picture"];
const REACHES = ["another server here", "opens another port", "outside"];

/** Runs the probe; not waited for in step, since the other server answers from this process. */
async function tryIt(what: string, line: string[]): Promise<Record<string, string>> {
  console.log(`\n--- ${what}`);
  const began = new Date(Date.now() - 1000);
  const [file = "", ...args] = line;
  const child = spawn(file, args, { cwd: app, env, stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk) => {
    said += chunk;
  });
  await once(child, "close");
  const last = said.trim().split("\n").at(-1) ?? "";
  const tried = last.startsWith("{") ? (JSON.parse(last) as Record<string, string>) : {};
  for (const [name, came] of Object.entries(tried)) console.log(`${name}: ${came}`);
  if (WORKS.some((name) => (tried[name] ?? "refused").startsWith("refused"))) refusals(began);
  return tried;
}

/** What the system wrote down that its sandbox refused since then: each once. */
function refusals(since: Date): void {
  const at = `${since.toLocaleDateString("sv")} ${since.toLocaleTimeString("sv")}`;
  const asks = ["-n", "/usr/bin/log", "show", "--start", at, "--style", "compact"];
  const only = ["--predicate", 'eventMessage CONTAINS "deny("'];
  const { stdout, stderr } = spawnSync("/usr/bin/sudo", [...asks, ...only], { encoding: "utf8" });
  const lines = stdout.split("\n").map((one) => one.replace(/^.*?Sandbox: /, ""));
  console.log([...new Set(lines)].slice(0, 60).join("\n"), stderr);
}

const open = await tryIt("no lock", command);
for (const name of WORKS)
  check(`no lock: ${name}`, !!open[name] && !open[name].startsWith("refused"));
for (const name of REACHES) check(`no lock: app: ${name}`, open[`app: ${name}`] === "REACHED"); // so a refusal below means something
const today = await tryIt("today's lock", locked(command, places));
for (const name of WORKS)
  check(`today's lock: ${name}`, !!today[name] && !today[name].startsWith("refused"));
const own = await tryIt("its own port only", locked(command, { ...places, only: port }));
for (const name of [...WORKS, "it can make a video"])
  check(`its own port only: ${name}`, !!own[name] && !own[name].startsWith("refused"));
for (const name of [
  "page: another server here",
  "page: outside",
  ...REACHES.map((one) => `app: ${one}`),
])
  check(`its own port only: no ${name}`, own[name]?.startsWith("refused") === true);

other.close();
execFileSync("/bin/rm", ["-rf", root]);
console.log(failed.length ? `\n${failed.length} failed` : "\nAll of it holds.");
process.exit(failed.length ? 1 : 0);
