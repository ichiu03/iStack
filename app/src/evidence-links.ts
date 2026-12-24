// The links the window may open in the user's browser besides a ticket's issue (issue-link.ts): the
// repo's own page, the list of its runs while one may be there that iStack can't find yet, and the pull requests of the board and the catch-up report the engine last gave,
// each only if it is one of the repo's GitHub pages. The main process keeps them and opens nothing
// else, so the window can't add a link.
import type { Board, CatchUp } from "../../engine/src/api.ts";

const PAGE =
  /^(?:issues\/[1-9][0-9]*|pull\/[1-9][0-9]*(?:#issuecomment-[1-9][0-9]*)?|actions\/runs\/[1-9][0-9]*(?:\/job\/[1-9][0-9]*(?:#step:[1-9][0-9]*:1)?|\/artifacts\/[1-9][0-9]*)?|blob\/[0-9a-f]{40}(?:\/[A-Za-z0-9%._~-]+)+)$/;

/** A repo as the board names it: "owner/name". */
const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** The URL parser reads it back unchanged, which also refuses dot segments, encoded or not. */
const isPlain = (url: string) => URL.canParse(url) && new URL(url).href === url;

/** `url` is the front page of `repo` on GitHub, and nothing under or beside it. */
export const isRepoPage = (url: string, repo: string): boolean =>
  REPO.test(repo) && url === `https://github.com/${repo}` && isPlain(url);

/** `url` is a page of `repo` on GitHub of a kind the engine builds, written exactly as it builds it. */
export function isRepoLink(url: string, repo: string): boolean {
  if (!REPO.test(repo)) return false;
  const site = `https://github.com/${repo}/`;
  if (!url.startsWith(site)) return false;
  const rest = url.slice(site.length);
  return PAGE.test(rest) && isPlain(url);
}

/** The pull requests of `tickets`, each link built here and passing `isRepoLink`. */
function pullsOf(repo: string, tickets: readonly { pr: number | null }[]): string[] {
  return tickets
    .filter((ticket) => ticket.pr !== null)
    .map((ticket) => `https://github.com/${repo}/pull/${ticket.pr}`)
    .filter((link) => isRepoLink(link, repo));
}

type Waiting = CatchUp["waiting"];
/** What waits, and the pull requests to settle first, whose tickets may have been put away. */
const withFirst = (waiting: Waiting) => [...waiting, ...waiting.flatMap((one) => one.first ?? [])];

/** The pull requests on the board, and of what waits: one with a secret in it is named only there. */
export const pullLinks = ({
  repo,
  tickets,
  waiting = [],
}: Pick<Board, "repo" | "tickets"> & Partial<Pick<Board, "waiting">>): string[] => [
  ...new Set(pullsOf(repo, [...tickets, ...withFirst(waiting)])),
];

/** The same pull requests' changed files. */
export const filesLinks = (board: Pick<Board, "repo" | "tickets">): string[] =>
  pullsOf(board.repo, board.tickets).map((link) => `${link}/files`);

/** The list of the repo's runs, once a ticket's run was stopped that GitHub hadn't listed; else none. */
export const runsLinks = ({ repo, tickets }: Pick<Board, "repo" | "tickets">): string[] =>
  REPO.test(repo) && tickets.some((ticket) => ticket.last_try?.cloud?.state === "unlisted")
    ? [`https://github.com/${repo}/actions`]
    : [];

/**
 * The pull requests a catch-up report names, on `repo`, the board's: only their numbers are taken
 * from the report, never a link or anything its text says.
 */
export function reportLinks(repo: string, report: CatchUp | null): string[] {
  if (!report) return [];
  const { waiting, merged, shipped, ready, stuck, sent_back, working } = report;
  return pullsOf(
    repo,
    [withFirst(waiting), merged, shipped, ready, stuck, sent_back, working].flat(),
  );
}
