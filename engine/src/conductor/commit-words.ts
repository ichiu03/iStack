// The messages of a run's commits, before the engine pushes them: GitHub messages whoever one mentions,
// in code or not, and closes whatever issue one says it fixes once that is on the default branch.
import { createHash } from "node:crypto";
import { type Clone, git, gitBytes, hardened, ownCommits, SAFE } from "./isolation.ts";
import { closingOnly, unmentioned } from "./public-text.ts";

/** The character that keeps a mention from being one, as its bytes are read here. */
const BROKEN = Buffer.from("\u200b").toString("latin1");

/**
 * A commit's bytes, one character each, with no mention in its message, nor a word that closes an issue, now a
 * child of `parent`: a merge keeps its second one, the newest base.
 */
function reworded(commit: string, parent: string): string {
  const end = `${commit}\n\n`.indexOf("\n\n");
  // Read as that character, so that one reworded before stays as it is.
  const message = commit.slice(end).replaceAll(BROKEN, "\u200b");
  const said = unmentioned(closingOnly(message, "", 0).text).replaceAll("\u200b", BROKEN);
  const head = commit.slice(0, end).replace(/^parent .*$/m, `parent ${parent}`);
  const now = `${head}${said}`;
  // A signature is of the commit as it was.
  return now === commit ? commit : `${head.replace(/\ngpgsig.*(?:\n .*)*/g, "")}${said}`;
}

/**
 * The run's checked commits (checkIncoming: a line of them from where its clone started, no commit of a base it merged in) with no
 * mention in their messages, nor a word that closes an issue: `tip` itself when none has one, else the last of
 * the commits made again, the same but for those words, their parents and any signature.
 */
export async function withoutMentions(
  clone: Pick<Clone, "mirror" | "base" | "merged">,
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

/** The id git gives a commit of these bytes, in a repo whose ids are as long as `like`. */
const idOf = (commit: string, like: string): string =>
  createHash(like.length === 40 ? "sha1" : "sha256")
    .update(`commit ${commit.length}\0`)
    .update(commit, "latin1")
    .digest("hex");

/**
 * What withoutMentions makes of each of these commits, given parents first: by their ids, those that it
 * makes again. `read` gives a commit's bytes.
 */
export async function madeAgain(
  commits: string[],
  read: (commit: string) => Promise<Buffer>,
): Promise<Map<string, string>> {
  const again = new Map<string, string>();
  for (const commit of commits) {
    const was = (await read(commit)).toString("latin1");
    const [, parent = ""] = /^parent (\w+)$/m.exec(was) ?? [];
    const now = reworded(was, again.get(parent) ?? parent);
    if (now !== was) again.set(commit, idOf(now, commit));
  }
  return again;
}
