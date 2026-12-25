// What setting the cloud up takes and what stands in GitHub's workflow: the key the user makes with one
// command, which never shows its private half, and a workflow with no input anyone could read.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { switchedOn } from "../../test-support/cloud-github.ts";
import { liveFiles } from "../src/bench/run-command.ts";
import { pack, unpack } from "../src/conductor/cloud-parcel.ts";
import { newKeys } from "../src/conductor/cloud-seal.ts";
import { onlyWords } from "../src/conductor/cloud-words.ts";
import { readCloudKey } from "../src/settings.ts";

const root = join(import.meta.dirname, "..", "..");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "istack-setup-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pnpm cloud-key", () => {
  /** Runs it with a gh that knows these branch limits, and keeps what it is given. */
  async function command(limits: string, settings = join(dir, "settings")) {
    const gh = `#!/bin/sh
echo "$@" >> '${dir}/calls'
if [ "$1" = api ]; then echo '${limits}'; else cat > '${dir}/secret'; fi`;
    writeFileSync(join(dir, "gh"), gh);
    chmodSync(join(dir, "gh"), 0o755);
    const env = { PATH: `${dir}:${process.env.PATH}`, ISTACK_SETTINGS: settings };
    const script = join(root, "engine", "src", "conductor", "cloud-key.ts");
    const run = promisify(execFile)(process.execPath, [script], { env });
    const { stdout, stderr } = await run.catch((error) => error);
    return { printed: `${stdout}${stderr}`, calls: readFileSync(join(dir, "calls"), "utf8") };
  }

  it("gives GitHub the private half and the settings the public one, and shows only that", async () => {
    const { printed, calls } = await command('{"branch_policies":[{"name":"main"}]}');
    const secret = readFileSync(join(dir, "secret"), "utf8");
    expect(calls).toContain("secret set CLOUD_JOB_KEY --env istack-agents --repo ichiu03/iStack");
    const saved = (await readCloudKey(join(dir, "settings"))) ?? "";
    expect(printed).toContain(saved);
    const request = {
      ...{ request_id: randomUUID(), public_key: newKeys().publicKey, base: "a".repeat(40) },
      ...{ branch: "istack/7/x/1", model: "m", effort: "low" as const, usd: "1", brief: "Words" },
    };
    const parcel = { request, afresh: null, conversation: null, saved: null };
    const { file, key } = pack(parcel, saved);
    const inputs = { ...request, parcel: "", parcel_key: key };
    expect(unpack(file, inputs, secret)).toEqual(parcel); // the two halves are one pair
    expect(() => unpack(file, { ...inputs, request_id: randomUUID() }, secret)).toThrow("another");
    expect(() => unpack(file, inputs, newKeys().privateKey)).toThrow("another key");
    expect(secret.length).toBeGreaterThan(40);
    expect(`${printed}${calls}${readFileSync(join(dir, "settings"), "utf8")}`).not.toContain(
      secret,
    );
  });

  it("says that GitHub has the new key already when the settings can't be written", async () => {
    writeFileSync(join(dir, "file"), "");
    const main = '{"branch_policies":[{"name":"main"}]}';
    const { printed } = await command(main, join(dir, "file", "settings"));
    const secret = readFileSync(join(dir, "secret"), "utf8");
    expect(printed).toContain("GitHub has the new key already");
    expect(printed).toContain("run this again");
    expect(printed).not.toContain("Done.");
    expect(printed).not.toContain(secret);
  });

  it.each([
    ["is open to every branch", '{"branch_policies":[]}'],
    ["is open to others than main", '{"branch_policies":[{"name":"main"},{"name":"claude/*"}]}'],
    ["isn't there", '{"message":"Not Found"}'],
  ])("changes nothing while the environment %s", async (_name, limits) => {
    const { printed, calls } = await command(limits);
    expect(printed).toContain("Nothing was changed.");
    expect(calls).not.toContain("secret");
    expect(await readCloudKey(join(dir, "settings"))).toBeUndefined();
  });
});

describe("the workflow", () => {
  const text = readFileSync(join(root, ".github", "workflows", "cloud-run.yml"), "utf8");
  const job = (yaml: string, name: string) =>
    yaml.split(new RegExp(`^ {2}${name}:$`, "m"))[1]?.split(/^ {2}(?:# )?[\w-]+:$/m)[0] ?? "";

  it("takes ids and keys, and starts no pretend work for a real ticket", () => {
    const inputs = [...(text.split("pull_request:")[0] ?? "").matchAll(/^ {6}(\w+):$/gm)];
    expect(inputs.map(([, name]) => name)).toEqual([
      ...["request_id", "public_key", "parcel", "parcel_key"],
    ]);
    expect(job(text, "agent")).toContain("github.event_name == 'pull_request' &&");
    expect(job(text, "agent")).not.toContain("workflow_dispatch");
    expect(text).not.toMatch(/^ {2}agent-on-main:/m);
  });

  // biome-ignore-start lint/suspicious/noTemplateCurlyInString: GitHub's own braces
  it("never runs two of one request at once, and gives the real job what it needs", () => {
    expect(text).toMatch(/^ {2}group: cloud-run-\$\{\{ inputs\.request_id \|\| /m);
    const real = job(switchedOn(), "agent-on-main");
    for (const needed of [
      ...["environment: istack-agents", "actions: read", "CLOUD_JOB_RUNS:"],
      ...["CLOUD_JOB_KEY: ${{ secrets.CLOUD_JOB_KEY }}", "github.ref == 'refs/heads/main'"],
    ]) {
      expect(real).toContain(needed);
    }
  });

  it.each(["agent", "agent-on-main", "sends-saves"])(
    "sends the work of the job %s as it goes, with the upload GitHub has fetched for its end",
    (name) => {
      const steps = job(switchedOn(), name).split(/^ {6}- /m);
      const at = (what: string) => steps.findIndex((step) => step.includes(what));
      const [start, agent] = [at("background: true"), at("run: exec /opt/istack/bin/node")];
      const [stop, last] = [at("cancel: saves"), at("uses: actions/upload-artifact@")];
      const works = agent < 0 ? at("exec /opt/istack/bin/node") : agent;
      expect([start, works, stop, last]).toEqual([start, start + 1, start + 2, start + 3]);
      expect(start).toBeGreaterThan(0);
      expect(steps[start]).toContain("id: saves");
      expect(steps[start]).toContain("uses: ./.github/actions/send-saves");
      expect(steps[start]).toContain("folder: ${{ runner.temp }}/cloud-run\n");
      const sha = /upload-artifact@(\w{40})/.exec(steps[last] ?? "")?.[1];
      expect(steps[start]).toContain(`uploader: actions/upload-artifact/${sha}`);
      // GitHub refuses the whole workflow for a condition there.
      expect(steps[stop]).not.toMatch(/^ +if:/m);
    },
  );
  // biome-ignore-end lint/suspicious/noTemplateCurlyInString: GitHub's own braces
});

it("keeps cloud runs' files from the benchmark's agents, wherever the store is", async () => {
  const files = await liveFiles(dir, { ISTACK_DB: "/elsewhere/tickets.db" });
  expect(files).toContain(join(dir, ".istack", "cloud"));
  expect(files).toContain("/elsewhere/cloud");
});

it("links what was said past anything left out of a conversation", async () => {
  const line = (type: string, uuid: string, parentUuid: string | null) =>
    JSON.stringify({ type, uuid, parentUuid });
  const text = [
    line("mode", "a", null),
    line("user", "b", "a"),
    line("attachment", "c", "b"),
    line("attachment", "d", "c"),
    line("assistant", "e", "d"),
    line("system", "f", "e"),
    '{"type":"assistant","uuid":"g","par',
  ].join("\n");
  const kept = (await onlyWords(text)).trim().split("\n");
  expect(kept.map((one) => JSON.parse(one))).toEqual([
    { type: "user", uuid: "b", parentUuid: null },
    { type: "assistant", uuid: "e", parentUuid: "b" },
    { type: "system", uuid: "f", parentUuid: "e" },
  ]);
});

describe("a conversation as long as its writer liked", () => {
  /** How many turns the rest of the engine gets while `work` goes on. */
  async function turnsDuring(work: Promise<unknown>): Promise<number> {
    let [turns, over] = [0, false];
    const spin = () => {
      turns += 1;
      if (!over) setImmediate(spin);
    };
    setImmediate(spin);
    await work.finally(() => {
      over = true;
    });
    return turns;
  }

  it("lets the engine go on while it is read", async () => {
    const text = `${JSON.stringify({ type: "user", uuid: "a" })}\n`.repeat(30_000);
    expect(await turnsDuring((async () => onlyWords(text))())).toBeGreaterThan(100);
  });

  it("is given up on at the first line that isn't one of Claude Code's", async () => {
    const text = `${JSON.stringify({ type: "user", uuid: "a" })}\n${"not JSON\n".repeat(900_000)}`;
    const reading = (async () => onlyWords(text))();
    const failed = expect(reading).rejects.toThrow("isn't a conversation");
    expect(await turnsDuring(reading.catch(() => {}))).toBeLessThan(20);
    await failed;
  });
});
