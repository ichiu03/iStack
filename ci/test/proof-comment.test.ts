import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOT,
  code,
  type GitHub,
  type Job,
  MARKER,
  postProof,
  type Run,
  zipEntryNames,
} from "../proof-comment.ts";

const REPO = "owner/repo";
const SITE = { server: "https://github.com", repo: REPO };
const SHA = "29df4e8eeaf943774c9e597e2517db366c9824c5";
const RUN_ID = 501;
const fixture = () => readFile(join(import.meta.dirname, "fixtures/e2e-results.zip"));

const run = (overrides: Partial<Run> = {}): Run => ({
  id: RUN_ID,
  event: "pull_request",
  head_sha: SHA,
  run_attempt: 1,
  status: "completed",
  conclusion: "failure",
  head_repository: { full_name: REPO },
  ...overrides,
});

const JOBS: Job[] = [
  {
    id: 77,
    name: "check",
    status: "completed",
    conclusion: "failure",
    steps: [
      { number: 1, name: "Set up job", status: "completed", conclusion: "success" },
      { number: 6, name: "Run pnpm lint", status: "completed", conclusion: "success" },
      { number: 10, name: "Run xvfb-run pnpm e2e", status: "completed", conclusion: "failure" },
      { number: 20, name: "Post Run actions/checkout", status: "completed", conclusion: "success" },
      { number: 23, name: "Complete job", status: "completed", conclusion: "success" },
    ],
  },
  { id: 78, name: "alfred", status: "completed", conclusion: "success", steps: [] },
];

const openPull = { number: 12, state: "open", head: { sha: SHA, repo: { full_name: REPO } } };

interface World {
  run?: Run;
  pulls?: unknown[];
  jobs?: Job[];
  artifacts?: unknown[];
  zip?: Buffer;
  comments?: unknown[];
}

/** A fake GitHub API answering the reads postProof makes, and recording its writes. */
function fakeGitHub(world: World) {
  const writes: { method: string; path: string; body: string }[] = [];
  const answers: [RegExp, () => unknown][] = [
    [/^\/repos\/owner\/repo\/actions\/runs\/501$/, () => world.run ?? run()],
    [/\/commits\/[0-9a-f]+\/pulls\?/, () => world.pulls ?? [openPull]],
    [/\/runs\/501\/jobs\?filter=latest/, () => ({ jobs: world.jobs ?? JOBS })],
    [/\/runs\/501\/artifacts\?name=e2e-results/, () => ({ artifacts: world.artifacts ?? [] })],
    [/\/issues\/12\/comments\?per_page=100&page=1$/, () => world.comments ?? []],
  ];
  const github: GitHub = {
    get: async <T>(path: string) => {
      const answer = answers.find(([pattern]) => pattern.test(path));
      if (!answer) throw new Error(`unexpected GET ${path}`);
      return answer[1]() as T;
    },
    send: async (method, path, body) => {
      writes.push({ method, path, body: (body as { body: string }).body });
    },
    download: async (path) => {
      if (path !== "/repos/owner/repo/actions/artifacts/9/zip" || !world.zip) {
        throw new Error(`unexpected download ${path}`);
      }
      return world.zip;
    },
  };
  return { github, writes };
}

const e2eArtifact = { id: 9, name: "e2e-results", expired: false };

describe("zipEntryNames", () => {
  it("lists every entry of a zip made by the zip tool", async () => {
    expect(zipEntryNames(await fixture())).toEqual([
      "app-starts-the-engine/",
      "app-starts-the-engine/connected-started.png",
      "app-ledger-panel/",
      "app-ledger-panel/ui-toggles.png",
      "app-ledger-panel/error-context.md",
    ]);
  });

  it("rejects data that isn't a zip, and a truncated one", async () => {
    expect(() =>
      zipEntryNames(Buffer.from("not a zip, but longer than a zip directory end")),
    ).toThrow("not a zip file");
    const zip = await fixture();
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(() => zipEntryNames(zip.subarray(end - 30))).toThrow();
  });
});

describe("code", () => {
  it("keeps untrusted text from ending the span or the table cell", () => {
    expect(code("a | b `c` \\ @x\n<img>")).toBe("`a _ b _c_ _ @x_<img>`");
  });
});

describe("postProof", () => {
  it("posts one comment with each job's result, the run link and the screenshots", async () => {
    const { github, writes } = fakeGitHub({ artifacts: [e2eArtifact], zip: await fixture() });
    expect(await postProof(github, SITE, RUN_ID)).toBe("Posted the proof comment on PR #12.");
    expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /repos/owner/repo/issues/12/comments",
    ]);
    const body = writes[0]?.body ?? "";
    const runUrl = "https://github.com/owner/repo/actions/runs/501";
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain(`[CI run 501](${runUrl}) (attempt 1) on \`29df4e8\`: **failure**`);
    expect(body).toContain(`| [\`check\`](${runUrl}/job/77) | failure |`);
    expect(body).toContain(`| [\`Run pnpm lint\`](${runUrl}/job/77#step:6:1) | success |`);
    expect(body).toContain(`| [\`Run xvfb-run pnpm e2e\`](${runUrl}/job/77#step:10:1) | failure |`);
    expect(body).toContain(`| [\`alfred\`](${runUrl}/job/78) | success |`);
    expect(body).not.toMatch(/Set up job|Complete job|Post Run/);
    expect(body).toContain(
      `2 screenshots in the [\`e2e-results\` artifact](${runUrl}/artifacts/9) (a zip; open it from the link):`,
    );
    expect(body).toContain("- `app-ledger-panel/ui-toggles.png`");
    expect(body).toContain("- `app-starts-the-engine/connected-started.png`");
    expect(body).not.toContain("error-context.md");
  });

  it("updates its own earlier comment in place, never a marked comment by someone else", async () => {
    const comments = [
      { id: 1, body: `${MARKER}\nplanted`, user: { login: "someone" } },
      { id: 2, body: "unrelated", user: { login: BOT } },
      { id: 3, body: `${MARKER}\nold proof`, user: { login: BOT } },
    ];
    const { github, writes } = fakeGitHub({ comments });
    expect(await postProof(github, SITE, RUN_ID)).toBe("Updated comment 3 on PR #12.");
    expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PATCH /repos/owner/repo/issues/comments/3",
    ]);
    expect(writes[0]?.body).toContain("CI uploaded no `e2e-results` artifact on this run.");
  });

  it("finds its comment past the first page of comments", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i, body: "hi", user: null }));
    const { github, writes } = fakeGitHub({ comments: page1 });
    const get = github.get;
    github.get = async <T>(path: string) =>
      path.endsWith("page=2")
        ? ([{ id: 500, body: MARKER, user: { login: BOT } }] as T)
        : get<T>(path);
    expect(await postProof(github, SITE, RUN_ID)).toBe("Updated comment 500 on PR #12.");
    expect(writes).toHaveLength(1);
  });

  it.each([
    ["a fork's run", run({ head_repository: { full_name: "fork/repo" } }), undefined],
    ["a push to main", run({ event: "push" }), undefined],
    [
      "a run whose PR has moved on",
      run(),
      [{ ...openPull, head: { ...openPull.head, sha: "f".repeat(40) } }],
    ],
    ["a closed PR", run(), [{ ...openPull, state: "closed" }]],
    [
      "a fork PR on the same commit",
      run(),
      [{ ...openPull, head: { sha: SHA, repo: { full_name: "fork/repo" } } }],
    ],
  ])("skips %s and writes nothing", async (_, theRun, pulls) => {
    const { github, writes } = fakeGitHub({ run: theRun, pulls });
    expect(await postProof(github, SITE, RUN_ID)).toMatch(/^Skipped: /);
    expect(writes).toEqual([]);
  });

  it("keeps untrusted job names and file names inside code spans", async () => {
    const zip = await fixture();
    const jobs: Job[] = [
      { id: 5, name: "x | y](https://evil) @owner\n# hi", status: "completed", conclusion: "<b>" },
    ];
    const { github, writes } = fakeGitHub({ jobs, artifacts: [e2eArtifact], zip });
    await postProof(github, SITE, RUN_ID);
    expect(writes[0]?.body).toContain(
      "| [`x _ y](https://evil) @owner_# hi`](https://github.com/owner/repo/actions/runs/501/job/5) | unknown |",
    );
  });

  it("still posts the table when the artifact can't be read", async () => {
    const { github, writes } = fakeGitHub({ artifacts: [e2eArtifact], zip: Buffer.from("junk") });
    await postProof(github, SITE, RUN_ID);
    expect(writes[0]?.body).toContain("| [`check`](");
    expect(writes[0]?.body).toContain("Couldn't list the [`e2e-results` artifact](");
    expect(writes[0]?.body).toContain("`not a zip file`");
  });
});
