// Which repo a call's tickets go to (the skill's file-drafts.sh): that of the folder the call runs in, which may
// not be the one the user has in mind. With another repo in the settings it says which one that is before the
// yes, and files nothing until the call has named it. The real script, with a pretend `gh`.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { callCopy } from "../../test-support/rough-claude.ts";
import { skillIn } from "../../test-support/skill-script.ts";

const [OURS, SECOND] = ["octo/demo", "octo/second"];

/** Knows a repo as the real one does: by GH_REPO, else by the folder it runs in. Only octo/demo is public. */
const GH = `#!/bin/sh
repo="\${GH_REPO:-$(git config remote.origin.url | sed -E 's|.*github.com/(.*)\\.git|\\1|')}"
echo "$1 $2 in $repo" >> "$HOME/calls"
case "$1 $2" in
  "api repos/{owner}/{repo}") [ -z "$OFFLINE" ] || { echo '{"message": "Not Found"}'; exit 1; }
    [ -z "$ODD" ] || { echo "$repo null"; exit; }
    case "$repo" in octo/demo) echo "$repo public" ;; *) echo "$repo private" ;; esac ;;
  "label list") printf '%s\\n' type:docs risk:low status:triage ;;
  "issue create") echo "https://github.com/$repo/issues/41" ;;
esac
`;
const DRAFT = `---
title: Sort the list
type: docs
---
### Goal
In my other project, the list is sorted.

### Risk
low
`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-goes-to-"));
  await mkdir(join(dir, "drafts"));
  await writeFile(join(dir, "drafts/01-list.md"), DRAFT);
  await writeFile(join(dir, "gh"), GH, { mode: 0o755 });
  await writeFile(join(dir, "calls"), "");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A call in a copy of `repo` with these settings, and what it gets from the script. */
async function callIn(repo: string, settings: string) {
  const cwd = await callCopy(join(dir, "copy"), repo);
  const script = join(await skillIn(OURS), "file-drafts.sh");
  await writeFile(join(dir, "settings"), settings);
  const env = {
    ...{ PATH: `${dir}:${process.env.PATH}`, HOME: dir, TMPDIR: dir },
    ISTACK_SETTINGS: join(dir, "settings"),
  };
  const asked = async (what: string) =>
    (await readFile(join(dir, "calls"), "utf8")).split("\n").filter((one) => one.startsWith(what));
  return {
    file(args: string[], over: Record<string, string> = {}) {
      const all = [join(dir, "drafts"), "--only", "01", ...args];
      const { status, stdout, stderr } = spawnSync(script, all, { cwd, env: { ...env, ...over } });
      return { status, said: `${stdout}${stderr}` };
    },
    created: () => asked("issue create"),
    looked: () => asked("api"),
  };
}

it.each([
  [OURS, "on", "public: anyone can read it", SECOND],
  [OURS, "off", "public: anyone can read it", SECOND],
  [SECOND, "on", "private: only those let in can read it", OURS],
])(
  "a call in %s with a second repo %s says so first, and files only in the repo it then names",
  async (repo, on, seen, other) => {
    const call = await callIn(repo, `repo.${SECOND}=${on}\n`);
    const dry = call.file([]);
    expect(dry).toMatchObject({
      status: 0,
      said: expect.stringContaining("would file: Sort the list"),
    });
    expect(dry.said).toContain(`goes to: ${repo}, which is ${seen}\n`);

    const unnamed = call.file(["--file"]);
    expect(unnamed).toMatchObject({ status: 1, said: expect.stringContaining(`add --to ${repo}`) });
    const wrong = call.file(["--file", "--to", other]);
    expect(wrong).toMatchObject({
      ...{ status: 1, said: expect.stringContaining(`These go to ${repo}, not ${other}.`) },
    });
    expect(wrong.said).toContain("in the window, with that repo on show");
    const unknown = call.file(["--file", "--to", "octo/other"]);
    expect(unknown).toMatchObject({
      ...{
        status: 1,
        said: expect.stringContaining("octo/other isn't one of the repos in iStack"),
      },
    });
    expect(unknown.said).not.toContain("window");
    expect(await call.created()).toEqual([]);

    const filed = call.file(["--file", "--to", repo.toUpperCase()]);
    expect(filed).toMatchObject({ status: 0, said: expect.stringContaining("filed #41") });
    expect(await call.created()).toEqual([`issue create in ${repo}`]);
  },
);

it("files nothing while GitHub doesn't say which repo it is", async () => {
  const call = await callIn(OURS, `repo.${SECOND}=on\n`);
  for (const args of [[], ["--file", "--to", OURS]]) {
    const { status, said } = call.file(args, { OFFLINE: "1" });
    expect([status, said]).toEqual([1, expect.stringContaining("didn't say which repo")]);
    expect(said).not.toMatch(/goes to|would file/);
  }
  expect(await call.created()).toEqual([]);
});

it("files nothing while GitHub doesn't say who can read it", async () => {
  const call = await callIn(OURS, `repo.${SECOND}=on\n`);
  const { status, said } = call.file(["--file", "--to", OURS], { ODD: "1" });
  expect([status, said]).toEqual([1, expect.stringContaining("didn't say who can read")]);
  expect(await call.created()).toEqual([]);
});

it("files nothing while the settings can't be reached: they may name another repo", async () => {
  const call = await callIn(OURS, `repo.${SECOND}=on\n`);
  await symlink(join(dir, "gone"), join(dir, "link"));
  // Below a file, which no user can look into, root included; and through a link to what isn't there now.
  for (const at of ["gh/settings", "link"]) {
    const { status, said } = call.file(["--file"], { ISTACK_SETTINGS: join(dir, at) });
    expect([status, said]).toEqual([1, expect.stringContaining("settings can't be read")]);
  }
  expect(await call.created()).toEqual([]);
});

it("needs no name with one repo, and calls none of it filed for one that is added later", async () => {
  const call = await callIn(OURS, "voice=on\n");
  expect(call.file([]).said).not.toContain("goes to");
  expect(call.file(["--file"])).toMatchObject({ status: 0 });
  expect(await call.looked()).toEqual([]);

  await writeFile(join(dir, "settings"), `repo.${SECOND}=on\n`);
  // Its #41 is no issue of the other repo's.
  const { status, said } = call.file([], { GH_REPO: SECOND });
  expect([status, said]).toEqual([1, expect.stringContaining(`went to ${OURS}`)]);
  expect(said).not.toContain("already filed");
  const again = call.file(["--file", "--to", OURS]);
  expect(again).toMatchObject({ status: 0, said: expect.stringContaining("already filed #41") });
  expect(await call.created()).toEqual([`issue create in ${OURS}`]);
});
