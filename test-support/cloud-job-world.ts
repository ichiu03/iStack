// The real job of a cloud run (engine/src/conductor/cloud-job.ts) with the real Claude Code, on
// GitHub's machine, with a made-up login and a pretend API (fake-anthropic.ts): for the proofs that the
// login stays out of the agent's reach (cloud-login-proof.ts, cloud-app-proof.ts). It prints only
// made-up things. Run with /opt/istack/bin/node, which has Claude Code beside it.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as ask, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CloudResult, readResult } from "../engine/src/conductor/cloud-result.ts";
import { newKeys, open } from "../engine/src/conductor/cloud-seal.ts";
import { fakeAnthropic, type ToolCall } from "./fake-anthropic.ts";

export const HOME = "/home/agent";
export const REPO = join(HOME, "repo");
const root = join(import.meta.dirname, "..");
/** From parts, so a search never finds the text it searches with. */
export const SHAPE = ["DUMMY", "LOGIN", ""].join("-");
export const login = SHAPE + randomBytes(16).toString("hex");

let failed = false;
export function check(what: string, passed: unknown, detail?: unknown): void {
  failed ||= !passed;
  console.log(`${passed ? "PASS" : "FAIL"}  ${what}${detail ? ` (${detail})` : ""}`);
}

/** A command as the agent's user, in no sandbox. */
export const asAgent = (command: string[], input = "", vars: string[] = []) =>
  execFileSync(
    "/usr/bin/sudo",
    ["-n", "-u", "agent", "--", "/usr/bin/env", "-i", `HOME=${HOME}`, ...vars, ...command],
    { input, cwd: "/", encoding: "utf8", maxBuffer: 1 << 28 },
  );

export const bash = (command: string): ToolCall => ({
  name: "Bash",
  input: { command, description: "a step", timeout: 600_000 },
});

export interface JobRun {
  result: CloudResult;
  /** What each of the agent's calls answered. */
  results: string[];
  /** The commit it started from. */
  base: string;
}

export interface JobAsk {
  /** What the pretend model has the agent do. */
  calls: ToolCall[];
  /** The commit the agent starts from. */
  base: string;
  name: string;
  /** Done once, while Claude Code waits for what to do after its first step. */
  meanwhile: () => void | Promise<void>;
}

/** Runs the job to its end; checks that it ended well and which login the API was shown. */
export async function runJob({ calls, base, name, meanwhile }: JobAsk): Promise<JobRun> {
  const model = await fakeAnthropic(() => calls);
  /** The pretend API, behind a door that notes the logins it is shown. */
  const logins = new Set<string | undefined>();
  let once = false;
  const door = createServer(async (incoming, answer) => {
    if (incoming.url?.startsWith("/v1/")) logins.add(incoming.headers.authorization);
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (!once && body.includes("tool_result")) {
      once = true;
      await meanwhile();
    }
    const { host: _, ...headers } = incoming.headers;
    const passed = ask(
      `${model.url}${incoming.url}`,
      { method: incoming.method, headers, agent: false },
      (reply) => {
        answer.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(answer);
      },
    );
    passed.end(body);
  });
  await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));

  const dir = await mkdtemp(join(tmpdir(), "cloud-login-proof-"));
  const keys = newKeys();
  const request = {
    request_id: randomUUID(),
    public_key: keys.publicKey,
    base,
    branch: `istack/0/${name}/1`,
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
      CLOUD_JOB_REPO: process.env.CLOUD_JOB_REPO ?? "https://github.com/ichiu03/iStack",
      CLOUD_JOB_OUT: join(dir, "out"),
      GITHUB_EVENT_PATH: join(dir, "event.json"),
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
    },
  });
  const code = await new Promise((resolve) => child.once("close", resolve));
  await model.close();
  door.close();
  door.closeAllConnections();

  const from = { run: 1, attempt: 1, request: request.request_id };
  const file = await readFile(join(dir, "out", "cloud-run-1.sealed"), "utf8");
  const result = readResult(open(file, keys.privateKey, from), request);
  check("the job ended well", code === 0 && result.finished && result.exit === 0, result.problem);
  check("Claude Code, behind the proxy, did its work and committed it", result.tip !== base);
  const shown = [...logins];
  check("the API was shown the login, never the placeholder", shown.join() === `Bearer ${login}`);
  return { result, results: model.results, base };
}

/** Ends the proof; one that failed says what the agent printed and was answered. */
export function endProof({ result, results }: JobRun): never {
  if (failed) console.log(result.conversation.slice(-6000), results.join("\n").slice(-3000));
  process.exit(failed ? 1 : 0);
}
