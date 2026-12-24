// Which pull request `try` may open, decided before anything of it is fetched: one whose branch is
// in this repo (never a fork's) and that the user's own GitHub login opened. The conductor's agents
// open theirs with that login too.
import { forRepo, type Gh } from "../gh.ts";

/** A whole commit id. */
export const COMMIT = /^[0-9a-f]{40}$/;

export interface TryPull {
  number: number;
  /** The commit everything here is about. */
  head: string;
  /** `OPEN`, `MERGED` or `CLOSED`. */
  state: string;
}

interface PullView {
  headRefOid: string;
  state: string;
  isCrossRepository: boolean;
  author: { login: string } | null;
}

/** The PR, or a refusal that says why it isn't opened. */
export async function readPull(gh: Gh, repo: string, number: number): Promise<TryPull> {
  const fields = "headRefOid,state,isCrossRepository,author";
  const [shown, login] = await Promise.all([
    forRepo(gh, repo)(["pr", "view", String(number), "--json", fields]),
    gh(["api", "user", "--jq", ".login"]),
  ]);
  const pull = JSON.parse(shown) as PullView;
  // Anything but a plain "no" counts as a fork.
  if (pull.isCrossRepository !== false) {
    throw new Error(`Pull request #${number} comes from a fork, so its code isn't run here.`);
  }
  if (!pull.author?.login || pull.author.login !== login.trim()) {
    throw new Error(
      `Pull request #${number} was opened by another account, so its code isn't run here.`,
    );
  }
  if (!COMMIT.test(pull.headRefOid)) {
    throw new Error(`GitHub gave pull request #${number} no commit.`);
  }
  return { number, head: pull.headRefOid, state: pull.state };
}
