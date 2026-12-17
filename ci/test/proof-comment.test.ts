import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOT,
  CI_WORKFLOW,
  changesCi,
  code,
  type GitHub,
  type Job,
  MARKER,
  postProof,
  type Run,
  renderComment,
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
  path: CI_WORKFLOW,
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
  files?: unknown[];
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
    [/\/pulls\/12\/files\?per_page=100&page=1$/, () => world.files ?? []],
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

const e2eArtifact = { id: 9, name: "e2e-results", expired: false, size_in_bytes: 1000 };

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

  it("refuses a zip64 directory rather than misreading it", async () => {
    const zip = Buffer.from(await fixture());
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    zip.writeUInt16LE(0xffff, end + 10);
    expect(() => zipEntryNames(zip)).toThrow("zip64 archives aren't supported");
  });
});

describe("code", () => {
  it("keeps untrusted text from ending the span or the table cell", () => {
    expect(code("a | b `c` \\ @x\n<img>")).toBe("`a _ b _c_ _ @x_<img>`");
  });

  it("cuts long text at 120 characters", () => {
    expect(code("a".repeat(200))).toBe(`\`${"a".repeat(120)}\``);
  });
});

describe("changesCi", () => {
  it.each([
    ".github/workflows/ci.yml",
    ".github/workflows/added.yml",
    ".github/pull_request_template.md",
    "test-support/helpers.ts",
    "vitest.config.ts",
    "playwright.config.ts",
    "package.json",
  ])("counts %s as changing CI", (file) => expect(changesCi(file)).toBe(true));

  it.each(["engine/src/server.ts", "engine/package.json", "docs/github.md", "e2e/app.spec.ts"])(
    "doesn't count %s",
    (file) => expect(changesCi(file)).toBe(false),
  );
});

describe("renderComment", () => {
  it("lists at most 50 screenshots and counts the rest", () => {
    const files = Array.from({ length: 53 }, (_, i) => `shot-${String(i).padStart(2, "0")}.png`);
    const body = renderComment(SITE, run(), [], { artifactId: 9, files });
    expect(body).toContain("53 screenshots in the");
    expect(body).toContain("- `shot-49.png`\n- and 3 more");
    expect(body).not.toContain("shot-50.png");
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
    expect(body).toContain(
      "- `app-ledger-panel/ui-toggles.png`\n- `app-starts-the-engine/connected-started.png`",
    );
    expect(body).not.toContain("error-context.md");
    expect(body).not.toContain("Warning");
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

  it("doesn't take a bot comment that only quotes the marker for its own", async () => {
    const comments = [{ id: 4, body: `> quoted:\n${MARKER}`, user: { login: BOT } }];
    const { github, writes } = fakeGitHub({ comments });
    expect(await postProof(github, SITE, RUN_ID)).toBe("Posted the proof comment on PR #12.");
    expect(writes.map(({ method }) => method)).toEqual(["POST"]);
  });

  it("warns at the top when the PR changes CI itself, naming the files", async () => {
    const files = [
      { filename: "engine/src/server.ts" },
      { filename: ".github/workflows/ci.yml" },
      { filename: "renamed.config.ts", previous_filename: "vitest.config.ts" },
    ];
    const { github, writes } = fakeGitHub({ files });
    await postProof(github, SITE, RUN_ID);
    const [marker, heading, blank, warning] = (writes[0]?.body ?? "").split("\n");
    expect([marker, heading, blank]).toEqual([MARKER, "## Proof from CI", ""]);
    expect(warning).toBe(
      "> **Warning: this PR changes CI itself** (`.github/workflows/ci.yml`, `vitest.config.ts`), " +
        "so these results come from CI as this PR changed it. Review those changes before trusting the results.",
    );
  });

  it("finds a CI change past the first page of the PR's files", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `docs/${i}.md` }));
    const { github, writes } = fakeGitHub({ files: page1 });
    const get = github.get;
    github.get = async <T>(path: string) =>
      path.includes("/files?") && path.endsWith("page=2")
        ? ([{ filename: "package.json" }] as T)
        : get<T>(path);
    await postProof(github, SITE, RUN_ID);
    expect(writes[0]?.body).toContain("changes CI itself** (`package.json`)");
  });

  it("finds its comment past the first page of comments", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i, body: "hi", user: null }));
    const { github, writes } = fakeGitHub({ comments: page1 });
    const get = github.get;
    github.get = async <T>(path: string) =>
      path.includes("/comments?") && path.endsWith("page=2")
        ? ([{ id: 500, body: MARKER, user: { login: BOT } }] as T)
        : get<T>(path);
    expect(await postProof(github, SITE, RUN_ID)).toBe("Updated comment 500 on PR #12.");
    expect(writes).toHaveLength(1);
  });

  it.each([
    ["a fork's run", run({ head_repository: { full_name: "fork/repo" } }), undefined],
    ["a push to main", run({ event: "push" }), undefined],
    ["another workflow named CI", run({ path: ".github/workflows/fake-ci.yml" }), undefined],
    ["a head SHA that isn't a commit SHA", run({ head_sha: "../../../user" }), undefined],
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

  it("treats an expired artifact as none", async () => {
    const artifacts = [{ ...e2eArtifact, expired: true }];
    const { github, writes } = fakeGitHub({ artifacts, zip: await fixture() });
    await postProof(github, SITE, RUN_ID);
    expect(writes[0]?.body).toContain("CI uploaded no `e2e-results` artifact on this run.");
  });

  it("doesn't download an artifact over 50 MB, and says so", async () => {
    const artifacts = [{ ...e2eArtifact, size_in_bytes: 50 * 1024 * 1024 + 1 }];
    const { github, writes } = fakeGitHub({ artifacts }); // no zip: a download would throw
    await postProof(github, SITE, RUN_ID);
    expect(writes[0]?.body).toContain(
      "artifact](https://github.com/owner/repo/actions/runs/501/artifacts/9): " +
        "`it is 51 MB, over the 50 MB this workflow downloads`.",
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
