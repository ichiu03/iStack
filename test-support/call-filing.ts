// A call that files its tickets by the skill's own file-drafts.sh, against a pretend `gh` that keeps what it was
// given, for tests of what a yes on a call starts.
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FAKE_REPO, issue } from "./github-fake.ts";
import { callCopy } from "./rough-claude.ts";
import { runSkillScript, skillIn } from "./skill-script.ts";
import type { RunIssue } from "./worker-fake.ts";

/** Makes issues #41 and on, or from $FIRST on, in the repo of the folder it runs in; each is a folder in `made`. */
const GH = `#!/bin/sh
repo="\${GH_REPO:-$(git config remote.origin.url | sed -E 's|.*github.com/(.*)\\.git|\\1|')}"
case "$1 $2" in
  "api repos/{owner}/{repo}") echo "$repo private" ;;
  "label list") printf '%s\\n' type:docs risk:low risk:medium risk:high risk:unsure status:triage ;;
  "issue create") made="$(dirname "$0")/made"; n=$((\${FIRST:-41} + $(ls "$made" | wc -l)))
    mkdir "$made/$n"; shift 2
    while [ $# -gt 0 ]; do case "$1" in
      --title) printf '%s' "$2" > "$made/$n/title" ;;
      --body-file) cp "$2" "$made/$n/body" ;;
      --label) echo "$2" >> "$made/$n/labels" ;;
    esac; shift 2; done
    echo "https://github.com/$repo/issues/$n" ;;
  "issue view") cat "$(dirname "$0")/made/$3/body" ;;
  "issue edit") cp "$5" "$(dirname "$0")/made/$3/body" ;;
esac
`;

export interface Draft {
  title?: string;
  goal?: string;
  risk?: string;
  waits?: string;
}
const GOAL = "The list is sorted, as “A to Z”.";
export const bodyOf = ({ goal = GOAL, risk = "low", waits = "none" }: Draft = {}) =>
  `### Goal\n${goal}\n\n### Risk\n${risk}\n\n### Depends on\n${waits}\n`;

/** A call in a copy of `repo`, in the folder `dir`; `env` is what its scripts get besides. */
export async function callFiling(dir: string, repo: string, env: Record<string, string> = {}) {
  const [bin, drafts] = [join(dir, "call-bin"), join(dir, "drafts")];
  await mkdir(join(bin, "made"), { recursive: true });
  await writeFile(join(bin, "gh"), GH, { mode: 0o755 });
  await mkdir(drafts);
  const copy = await callCopy(join(dir, "call"), repo);
  const all = { GIT_DIR: `${copy}/.git`, PATH: `${bin}:${process.env.PATH}`, ...env };
  const read = (number: string, name: string) => readFile(join(bin, "made", number, name), "utf8");
  return {
    draft: (nn: string, one: Draft = {}) =>
      writeFile(
        join(drafts, `${nn}-list.md`),
        `---\ntitle: ${one.title ?? "Sort the list"}\ntype: docs\n---\n\n${bodyOf(one)}`,
      ),
    /** Files draft `nn` on the user's yes, which starts it when their `words` are given. */
    file: (port: number, nn: string, words?: string, ...more: string[]) => {
      const start = words === undefined ? [] : ["--start", words];
      const args = [drafts, "--file", "--only", nn, ...more, ...start];
      return runSkillScript("file-drafts.sh", args, port, all);
    },
    /** The same, cut off when `cut` says so, as when the call's shell is ended: only the script, not what it runs. */
    async fileUntil(port: number, nn: string, words: string, cut: AbortSignal) {
      const own = await skillIn(FAKE_REPO);
      const env = { ISTACK_SETTINGS: join(own, "no-settings"), ISTACK_ENGINE_PORT: `${port}` };
      const args = [drafts, "--file", "--only", nn, "--start", words];
      const running = execFile(join(own, "file-drafts.sh"), args, {
        ...{ env: { ...process.env, ...env, ...all }, signal: cut, killSignal: "SIGKILL" },
      });
      running.on("error", () => {}); // the cut, said before the script is really gone
      await new Promise((gone) => running.once("exit", gone));
    },
    run: (script: string, args: string[], port: number) => runSkillScript(script, args, port, all),
    /** What GitHub has of them. */
    made: async (): Promise<RunIssue[]> =>
      Promise.all(
        (await readdir(join(bin, "made"))).map(async (number) => ({
          ...issue(Number(number), (await read(number, "labels")).trim().split("\n")),
          ...{ title: await read(number, "title"), body: await read(number, "body") },
        })),
      ),
  };
}
