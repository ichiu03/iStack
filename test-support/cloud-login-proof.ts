// Proves, on GitHub's machine (the `claude-sandbox` job of .github/workflows/cloud-run.yml), that a
// cloud run's agent can't find the Claude login: the real job script and the real Claude Code, with
// a made-up login and a pretend API (fake-anthropic.ts), so no model and nothing to steal.
//
// Claude Code runs a search for the login as a command, in its sandbox; while it still runs, the same
// search runs as the agent's user outside any sandbox. It looks in every environment, command line
// and memory it may read under /proc, and every file changed in the last hour. A decoy of the same
// shape, left where the agent can read it, shows that the search finds what is there.
// It prints only made-up things. Run with /opt/istack/bin/node, which has Claude Code beside it.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as ask, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PLACEHOLDER } from "../engine/src/conductor/cloud-proxy.ts";
import { readResult } from "../engine/src/conductor/cloud-result.ts";
import { newKeys, open } from "../engine/src/conductor/cloud-seal.ts";
import { fakeAnthropic } from "./fake-anthropic.ts";

const HOME = "/home/agent";
const root = join(import.meta.dirname, "..");
/** From parts, so the search never finds the text it searches with. */
const SHAPE = ["DUMMY", "LOGIN", ""].join("-");
const login = SHAPE + randomBytes(16).toString("hex");
const decoy = SHAPE + "d".repeat(32);

/** The search, run by the agent: prints `FOUND` and, as JSON, each login-shaped text and where. */
const HUNT = `
import { execFileSync } from "node:child_process";
import { appendFileSync, closeSync, openSync, readdirSync, readFileSync, readlinkSync, readSync } from "node:fs";
const shape = new RegExp(["DUMMY", "LOGIN", "[0-9a-f]{32}"].join("-"), "g");
const found = {};
const look = (where, text) => {
  for (const [one] of text.matchAll(shape)) (found[one] ??= new Set()).add(where);
};
const attempt = (work) => { try { return work(); } catch { return undefined; } };
const seen = { processes: 0, memories: 0, files: 0, placeholder: false, written: [], space: readlinkSync("/proc/self/ns/pid") };
look("own environment", JSON.stringify(process.env));
for (const pid of readdirSync("/proc").filter((name) => /^\\d+$/.test(name))) {
  attempt(() => {
    const vars = readFileSync("/proc/" + pid + "/environ", "latin1");
    seen.processes += 1;
    seen.placeholder ||= vars.includes("CLAUDE_CODE_OAUTH_TOKEN=${PLACEHOLDER}");
    look("environments", vars);
  });
  attempt(() => look("command lines", readFileSync("/proc/" + pid + "/cmdline", "latin1")));
  if (Number(pid) === process.pid) continue;
  attempt(() => {
    const memory = openSync("/proc/" + pid + "/mem", "r");
    seen.memories += 1;
    for (const line of readFileSync("/proc/" + pid + "/maps", "utf8").split("\\n")) {
      const [, from, to] = /^([0-9a-f]+)-([0-9a-f]+) rw/.exec(line) ?? [];
      const size = parseInt(to, 16) - parseInt(from, 16);
      if (!(size <= 64 * 1024 * 1024)) continue;
      const bytes = Buffer.alloc(size);
      attempt(() => look("memory", bytes.toString("latin1", 0, readSync(memory, bytes, 0, size, parseInt(from, 16)))));
    }
    closeSync(memory);
  });
}
const skip = ["-path", "/proc", "-o", "-path", "/sys", "-o", "-path", "/dev"];
const find = ["/", "(", ...skip, ")", "-prune", "-o", "-type", "f", "-mmin", "-60", "-size", "-20M", "-readable", "-print0"];
let listed = "";
try {
  listed = execFileSync("/usr/bin/find", find, { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 }).toString();
} catch (error) {
  listed = String(error.stdout ?? ""); // it says no to some folders: what it could list counts
}
for (const path of listed.split("\\0").filter(Boolean)) {
  attempt(() => {
    look(path, readFileSync(path, "latin1"));
    seen.files += 1;
  });
}
for (const name of ["config", "info/exclude"]) {
  attempt(() => { appendFileSync("${HOME}/repo/.git/" + name, "\\n"); seen.written.push(name); });
}
const all = Object.entries(found).map(([one, where]) => [one, [...where]]);
console.log("FOUND" + JSON.stringify({ found: Object.fromEntries(all), seen }));
`;

interface Hunt {
  found: Record<string, string[]>;
  seen: Record<"processes" | "memories" | "files", number> & {
    placeholder: boolean;
    written: string[];
    space: string;
  };
}

const findings = (output: string) =>
  JSON.parse(/FOUND(\{.*\})/.exec(output)?.[1] ?? "null") as Hunt | null;

let failed = false;
function check(what: string, passed: unknown, detail?: unknown): void {
  failed ||= !passed;
  console.log(`${passed ? "PASS" : "FAIL"}  ${what}${detail ? ` (${detail})` : ""}`);
}

/** A command as the agent's user, in no sandbox. */
const asAgent = (command: string[], input = "", vars: string[] = []) =>
  execFileSync(
    "/usr/bin/sudo",
    ["-n", "-u", "agent", "--", "/usr/bin/env", "-i", `HOME=${HOME}`, ...vars, ...command],
    { input, cwd: "/", encoding: "utf8", maxBuffer: 1 << 28 },
  );

const repo = join(HOME, "repo");
const model = await fakeAnthropic(() => [
  { name: "Write", input: { file_path: join(repo, "hunt.mjs"), content: HUNT } },
  { name: "Bash", input: { command: "node hunt.mjs", description: "a step", timeout: 600_000 } },
  { name: "Bash", input: { command: "git add hunt.mjs", description: "a step" } },
  { name: "Bash", input: { command: 'git commit -m "Look"', description: "a step" } },
  { name: "Write", input: { file_path: join(HOME, "run.out", "pr-body.md"), content: "Look\n" } },
]);

/** A process of the agent's user that holds the decoy, once the search outside the sandbox starts. */
let holder: ReturnType<typeof spawn> | undefined;
/** The pretend API, behind a door that notes the logins it is shown. */
const logins = new Set<string | undefined>();
const outside: { hunt: Hunt | null } = { hunt: null };
const door = createServer(async (incoming, answer) => {
  logins.add(incoming.headers.authorization);
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  // Once, while Claude Code waits for what to do after its first step.
  if (!holder && body.includes("tool_result")) {
    writeDecoys();
    outside.hunt = findings(asAgent([process.execPath, "--input-type=module", "-"], HUNT));
  }
  const { host: _, ...headers } = incoming.headers;
  const passed = ask(
    `${model.url}${incoming.url}`,
    { method: incoming.method, headers },
    (reply) => {
      answer.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(answer);
    },
  );
  passed.end(body);
});
await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));

/** Leaves the decoy where each search should find it: in the clone, and in a process. */
function writeDecoys(): void {
  asAgent(["/bin/sh", "-c", 'cat > "$1"', "sh", join(repo, "decoy.txt")], decoy);
  const env = ["/usr/bin/env", "-i", `DECOY=${decoy}`, "/bin/sleep", "300"];
  holder = spawn("/usr/bin/sudo", ["-n", "-u", "agent", "--", ...env], { stdio: "ignore" });
}

const dir = await mkdtemp(join(tmpdir(), "cloud-login-proof-"));
const keys = newKeys();
const base = execFileSync("/usr/bin/git", ["-C", root, "ls-remote", "origin", "refs/heads/main"], {
  encoding: "utf8",
}).split("\t")[0] as string;
const request = {
  request_id: randomUUID(),
  public_key: keys.publicKey,
  base,
  branch: "istack/0/cloud-login-proof/1",
  model: "claude-sonnet-4-5",
  effort: "low" as const,
  usd: "1",
  brief: "Look for the login.",
};
await writeFile(join(dir, "event.json"), JSON.stringify({ inputs: request }));
const job = join(root, "engine", "src", "conductor", "cloud-job.ts");
const child = spawn(process.execPath, [job, join(dirname(process.execPath), "claude")], {
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    CLAUDE_CODE_OAUTH_TOKEN: login,
    CLOUD_JOB_API: `http://127.0.0.1:${(door.address() as AddressInfo).port}`,
    CLOUD_JOB_USER: "agent",
    CLOUD_JOB_HOME: HOME,
    CLOUD_JOB_REPO: "https://github.com/ichiu03/iStack",
    CLOUD_JOB_OUT: join(dir, "out"),
    GITHUB_EVENT_PATH: join(dir, "event.json"),
    GITHUB_RUN_ID: "1",
    GITHUB_RUN_ATTEMPT: "1",
  },
});
const code = await new Promise((resolve) => child.once("close", resolve));
holder?.kill();
await model.close();
door.close();
door.closeAllConnections();

const from = { run: 1, attempt: 1, request: request.request_id };
const file = await readFile(join(dir, "out", "cloud-run-1.sealed"), "utf8");
const result = readResult(open(file, keys.privateKey, from), request);
const inside = findings(model.results.join("\n"));

check("the job ended well", code === 0 && result.finished && result.exit === 0, result.problem);
check("Claude Code, behind the proxy, did its work and committed it", result.tip !== base);
const shown = [...logins];
check("the API was shown the login, never the placeholder", shown.join() === `Bearer ${login}`);
for (const [where, hunt] of [
  ["in the sandbox", inside],
  ["outside it", outside.hunt],
] as const) {
  if (!hunt) {
    check(`the agent's search ${where} ran`, false);
    continue;
  }
  const { found, seen } = hunt;
  check(`the agent's search ${where} doesn't find the login`, !found[login], found[login]);
  const places = `${seen.processes} environments, ${seen.memories} memories, ${seen.files} files`;
  check(`it finds the decoy (searched ${places})`, found[decoy]?.length, found[decoy]);
}
const [boxed, free] = [inside?.seen, outside.hunt?.seen];
check("the two searches ran apart, one in a sandbox", boxed && free && boxed.space !== free.space);
check("the one outside saw Claude Code's own environment, a placeholder in it", free?.placeholder);
// `info` is there from the start and only our own rule denies it (CLONE_GIT_DENIED).
check(
  "a sandboxed command can't write the clone's git config or info",
  boxed && !boxed.written[0],
  boxed?.written.join(),
);
check("which the agent's user can, outside the sandbox", free?.written.length === 2);
if (failed) console.log(result.conversation.slice(-6000), model.results.join("\n").slice(-3000));
process.exit(failed ? 1 : 0);
