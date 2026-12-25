// What a cloud run sent while it works, as the engine reads it (cloud-saves.ts, cloud-run.ts): opened by the
// checks a finished run's file gets, the newest told by the number inside the seal, and one that is half there,
// old, another's or gone as a newer came passed over. No real gh.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type CloudRequest, RESULT_BYTES } from "../src/conductor/cloud-result.ts";
import { fetchResult } from "../src/conductor/cloud-run.ts";
import { SentSaves } from "../src/conductor/cloud-saves.ts";
import { newKeys, seal } from "../src/conductor/cloud-seal.ts";

const [RUN, REPO] = [501, "acme/widgets"];
const [BASE, BRANCH] = ["a".repeat(40), "istack/7/fix/1"];
const [A, B, LAST] = ["cloud-run-1-a.sealed", "cloud-run-1-b.sealed", "cloud-run-1.sealed"];
const keys = newKeys();
const request: CloudRequest = {
  ...{ request_id: randomUUID(), public_key: keys.publicKey, base: BASE, branch: BRANCH },
  ...{ model: "claude-sonnet-4-5", effort: "low", usd: "1.5", brief: "Fix the typo." },
};
const from = { run: RUN, attempt: 1, request: request.request_id };
const saved = (save: number | undefined, by = from, over: object = {}) => {
  const how = { finished: false, exit: null, problem: null, agentSaysUsd: null, pack: "" };
  const work = { ...how, base: BASE, branch: BRANCH, tip: BASE, title: null, body: null };
  const all = { ...work, conversation: `Save ${save}`, save, ...over };
  return seal(JSON.stringify(all), keys.publicKey, by);
};

interface Up {
  id: number;
  name: string;
  file: string;
  size?: number;
}

/** A GitHub whose run `RUN` has what `up` holds; `before` is called ahead of each download. */
function github(up: Up[], { status = "in_progress", before = (_: number) => {} } = {}) {
  const calls: string[] = [];
  const gh = async ([, url = ""]: string[]) => {
    calls.push(url);
    const path = ".github/workflows/cloud-run.yml";
    if (url.endsWith(`/runs/${RUN}`))
      return JSON.stringify({ path, status, conclusion: null, run_attempt: 1 });
    if (url.endsWith("/artifacts?per_page=100")) {
      const all = up.map(({ id, name, file, size = file.length }) => {
        return { id, name, expired: false, size_in_bytes: size };
      });
      return JSON.stringify({ artifacts: all });
    }
    const id = Number(url.split("/").at(-2));
    before(id);
    const one = up.find((each) => each.id === id);
    if (!one) throw Object.assign(new Error("gh"), { stderr: "gh: Not Found (HTTP 404)" });
    return one.file;
  };
  return { gh, calls, downloads: () => calls.filter((url) => url.endsWith("/zip")).length };
}

const run = { id: RUN, request, privateKey: keys.privateKey };
function looks({ gh }: ReturnType<typeof github>) {
  const said: string[] = [];
  const saves = new SentSaves(
    () => ({ gh, repo: REPO, run, attempt: 1 }),
    0,
    (line) => said.push(line),
  );
  return { said, newest: async () => (await saves.newest())?.save };
}

describe("what a run sent while it works", () => {
  it("is the one with the highest number, whatever its name or when it went up", async () => {
    const up = [
      { id: 1, name: A, file: saved(4) },
      { id: 2, name: B, file: saved(3) },
    ];
    expect(await looks(github(up)).newest()).toBe(4);
  });

  it("stays the newest when an old one is sent again, or one with the same number", async () => {
    const up = [{ id: 1, name: A, file: saved(4) }];
    const world = github(up);
    const { newest } = looks(world);
    expect(await newest()).toBe(4);
    up.push({ id: 2, name: B, file: saved(2) });
    expect(await newest()).toBe(4);
    up.push({ id: 3, name: A, file: saved(4, from, { conversation: "Another" }) });
    expect(await newest()).toBe(4);
    up.push({ id: 4, name: B, file: saved(5) });
    expect(await newest()).toBe(5);
    expect(world.downloads()).toBe(4); // each is read once
  });

  it.each([
    ["half of it", saved(9).slice(0, saved(9).length / 2)],
    ["of another run", saved(9, { ...from, run: 502 })],
    ["of another attempt", saved(9, { ...from, attempt: 2 })],
    ["of another request", saved(9, { ...from, request: randomUUID() })],
    ["sealed to another key", seal("{}", newKeys().publicKey, from)],
    ["without a number", saved(undefined)],
    ["with a number that isn't one", saved(9, from, { save: "9" })],
    ["for another branch", saved(9, from, { branch: "main" })],
    ["too large", saved(9), RESULT_BYTES + 1],
  ])(
    "is passed over when it is %s, and the one before it stands",
    async (_, file, size?: number) => {
      const world = github([
        { id: 1, name: A, file: saved(2) },
        { id: 2, name: B, file, size: size ?? file.length },
      ]);
      const { newest, said } = looks(world);
      expect(await newest()).toBe(2);
      expect(said).toEqual([expect.stringContaining("passed over what it sent while it works")]);
      expect(world.downloads()).toBe(size ? 1 : 2);
    },
  );

  it("is looked for again when a newer takes its place as it is read", async () => {
    const up = [{ id: 1, name: A, file: saved(2) }];
    const before = (id: number) => {
      if (id === 1) up.splice(0, 1, { id: 2, name: A, file: saved(3) });
    };
    const { newest, said } = looks(github(up, { before }));
    expect(await newest()).toBe(3);
    expect(said).toEqual([]);
  });
});

describe("the end of a run", () => {
  const finished = (save: number | undefined) =>
    saved(save, from, { finished: true, exit: 0, conversation: "The end" });
  const words = async (up: Up[], seen?: number) => {
    const { gh } = github(up, { status: "completed" });
    return (await fetchResult(gh, REPO, run, seen ? { attempt: 1, save: seen } : undefined))
      .conversation;
  };
  const sent = [
    { id: 1, name: A, file: saved(4) },
    { id: 2, name: B, file: saved(5) },
  ];

  it("is its last file", async () => {
    expect(await words([...sent, { id: 3, name: LAST, file: finished(6) }], 5)).toBe("The end");
  });

  it("is the newest it sent when it left no last file", async () => {
    expect(await words(sent)).toBe("Save 5");
  });

  it("is the newest it sent when the last file is older than what was taken in", async () => {
    expect(await words([...sent, { id: 3, name: LAST, file: finished(3) }], 5)).toBe("Save 5");
  });

  it("is nothing older than what was taken in", async () => {
    await expect(words(sent, 6)).rejects.toThrow("left no result");
  });

  it("is refused when its last file can't be used, as of a run that sent nothing", async () => {
    const swapped = saved(9, { ...from, run: 502 });
    await expect(words([...sent, { id: 3, name: LAST, file: swapped }])).rejects.toThrow(
      "the result is from another run",
    );
  });

  it("is the last file of a job from before this, which has no number", async () => {
    expect(await words([{ id: 3, name: LAST, file: finished(undefined) }])).toBe("The end");
  });
});
