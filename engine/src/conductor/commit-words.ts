// The messages of a run's commits, before the engine pushes them: GitHub messages whoever one mentions,
// in code or not.
import { type Clone, git, gitBytes, hardened, ownCommits, SAFE } from "./isolation.ts";
import { unmentioned } from "./public-text.ts";

/**
 * A commit's bytes, one character each, with no mention in its message, now a child of `parent`: a merge
 * keeps its second one, the newest base.
 */
function reworded(commit: string, parent: string): string {
  const end = `${commit}\n\n`.indexOf("\n\n");
  const message = commit.slice(end);
  const said = unmentioned(message).replaceAll("\u200b", Buffer.from("\u200b").toString("latin1"));
  const head = commit.slice(0, end).replace(/^parent .*$/m, `parent ${parent}`);
  const now = `${head}${said}`;
  // A signature is of the commit as it was.
  return now === commit ? commit : `${head.replace(/\ngpgsig.*(?:\n .*)*/g, "")}${said}`;
}

/**
 * The run's checked commits (checkIncoming: a line of them from where its clone started, no commit of a base it merged in) with no
 * mention in their messages: `tip` itself when none has one, else the last of the commits made again,
 * the same but for those words, their parents and any signature.
 */
export async function withoutMentions(
  clone: Clone,
  tip: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const at = ["-C", clone.mirror, ...SAFE];
  const own = hardened(env);
  const list = await git(
    [...at, "rev-list", "--reverse", "--topo-order", ...ownCommits(clone, tip)],
    own,
  );
  let parent = clone.base;
  for (const commit of list.split("\n").filter(Boolean)) {
    const was = (await gitBytes([...at, "cat-file", "commit", commit], own)).toString("latin1");
    const now = reworded(was, parent);
    const write = [...at, "hash-object", "-t", "commit", "-w", "--stdin"];
    const made = () => gitBytes(write, own, 120_000, Buffer.from(now, "latin1"));
    parent = now === was ? commit : (await made()).toString().trim();
  }
  return parent;
}
