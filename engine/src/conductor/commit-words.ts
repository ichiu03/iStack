// The messages of a run's commits, before the engine pushes them: GitHub messages whoever one mentions,
// in code or not.
import { type Clone, git, gitBytes, hardened, SAFE } from "./isolation.ts";
import { unmentioned } from "./public-text.ts";

/**
 * The run's checked commits (checkIncoming: a line of them from where its clone started) with no
 * mention in their messages: `tip` itself when none has one, else the last of the commits made again,
 * the same but for those words and their parents.
 */
export async function withoutMentions(
  { mirror, base }: Clone,
  tip: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const at = ["-C", mirror, ...SAFE];
  const own = hardened(env);
  const list = await git([...at, "rev-list", "--reverse", "--topo-order", `${base}..${tip}`], own);
  let parent = base;
  for (const commit of list.split("\n").filter(Boolean)) {
    const was = await git([...at, "cat-file", "commit", commit], own);
    const end = `${was}\n\n`.indexOf("\n\n");
    const head = was.slice(0, end).replace(/^parent .*$/m, `parent ${parent}`);
    const now = `${head}${unmentioned(was.slice(end))}`;
    if (now === was) parent = commit;
    else {
      const write = [...at, "hash-object", "-t", "commit", "-w", "--stdin"];
      parent = (await gitBytes(write, own, 120_000, now)).toString().trim();
    }
  }
  return parent;
}
