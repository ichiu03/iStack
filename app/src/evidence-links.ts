// The links the window may open in the user's browser besides a ticket's issue (issue-link.ts): the
// pull requests of the board and the catch-up report the engine last gave, and only if each is one of
// the repo's GitHub pages. The main process keeps them and opens nothing else, so the window can't add a link.
import type { Board, CatchUp } from "../../engine/src/api.ts";

const PAGE =
  /^(?:issues\/[1-9][0-9]*|pull\/[1-9][0-9]*(?:#issuecomment-[1-9][0-9]*)?|actions\/runs\/[1-9][0-9]*(?:\/job\/[1-9][0-9]*(?:#step:[1-9][0-9]*:1)?|\/artifacts\/[1-9][0-9]*)?|blob\/[0-9a-f]{40}(?:\/[A-Za-z0-9%._~-]+)+)$/;

/** `url` is a page of `repo` on GitHub of a kind the engine builds, written exactly as it builds it. */
export function isRepoLink(url: string, repo: string): boolean {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) return false;
  const site = `https://github.com/${repo}/`;
  if (!url.startsWith(site)) return false;
  const rest = url.slice(site.length);
  if (!PAGE.test(rest)) return false;
  // The URL parser must read it back unchanged, which also refuses dot segments, encoded or not.
  return URL.canParse(url) && new URL(url).href === url;
}

/** The pull requests of `tickets`, each link built here and passing `isRepoLink`. */
function pullsOf(repo: string, tickets: readonly { pr: number | null }[]): string[] {
  return tickets
    .filter((ticket) => ticket.pr !== null)
    .map((ticket) => `https://github.com/${repo}/pull/${ticket.pr}`)
    .filter((link) => isRepoLink(link, repo));
}

/** The pull requests on the board. */
export const pullLinks = ({ repo, tickets }: Pick<Board, "repo" | "tickets">): string[] =>
  pullsOf(repo, tickets);

/**
 * The pull requests a catch-up report names, on `repo`, the board's: only their numbers are taken
 * from the report, never a link or anything its text says.
 */
export function reportLinks(repo: string, report: CatchUp | null): string[] {
  if (!report) return [];
  const { waiting, merged, shipped, stopped, failed, working } = report;
  return pullsOf(repo, [waiting, merged, shipped, stopped, failed, working].flat());
}
