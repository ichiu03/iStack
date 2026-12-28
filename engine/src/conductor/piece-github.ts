// What a ticket's small pull requests, and the big one they add up to, are on GitHub and in git: the branches
// the engine pushes from its mirror, always with a lease, and the pull requests it finds before it opens any.
// Nothing here decides or notes anything; pieces.ts does.
import { writeFile } from "node:fs/promises";
import { pieceBranch } from "../../../ci/small-pr.ts";
import type { Attempt } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { viewPr } from "../review/gather.ts";
import {
  freshMirror,
  git,
  handedRef,
  hardened,
  type InMirror,
  type IsolationPlaces,
  isIn,
  mirrorOf,
  pushFrom,
  refuseNamed,
  SAFE,
  SAVER,
  serial,
} from "./isolation.ts";
import type { PieceRow, TicketBranch } from "./piece-rows.ts";
import { closingOnly } from "./public-text.ts";

export interface GitDeps {
  isolation: IsolationPlaces;
  env: NodeJS.ProcessEnv;
}

export interface GithubDeps extends GitDeps {
  gh: Gh;
  /** Throws `Held` once the ticket may not go on: asked right before each push and each pull request. */
  still(): void;
}

/** What becomes of what someone else pushed to a small pull request, for the user. */
export const LEFT_OUT =
  "What they pushed isn't in the ticket's branch, so the big pull request won't have it unless they merge it into that branch";

/** The ticket may not go on just now: it was held or stopped, or the engine is closing. Nothing is wrong. */
export class Held extends Error {}

/** Someone else had a hand in it, and what they did: "pushed to small pull request #7". */
export class Theirs extends Error {}

export const branchOf = ({ number, attempt, n }: Pick<PieceRow, "number" | "attempt" | "n">) =>
  pieceBranch(number, attempt, n);

interface Listed {
  number: number;
  state: string;
  isCrossRepository: boolean;
  author?: { login?: string };
}

/** What a pull request is from and into; `after`: only one with a higher number counts. */
interface From {
  head: string;
  base?: string;
  after?: number;
}

/** The pull request from `head` into `base` (any, when left out) that this login opened; undefined for none. */
async function findPr(gh: Gh, login: string, { head, base, after = 0 }: From) {
  const args = ["pr", "list", "--head", head, ...(base ? ["--base", base] : []), "--state", "all"];
  const text = await gh([...args, "--json", "number,state,isCrossRepository,author"]);
  const ours = (JSON.parse(text) as Listed[]).filter(
    (one) => !one.isCrossRepository && one.author?.login === login && one.number > after,
  );
  return ours.find(({ state }) => state === "OPEN") ?? ours[0];
}

/** Finds the pull request, or opens it; answers its number, whether it is still open, and whether it was there. */
async function openPr(
  { gh, still }: Pick<GithubDeps, "gh" | "still">,
  login: string,
  { title, file, ...from }: From & { title: string; file: string },
): Promise<{ number: number; open: boolean; there: boolean }> {
  const { head, base } = from;
  const there = await findPr(gh, login, from);
  if (there) return { number: there.number, open: there.state === "OPEN", there: true };
  const into = base ? ["--base", base] : [];
  still();
  const create = ["pr", "create", ...into, "--head", head, "--title", title, "--body-file", file];
  // By what it answers: GitHub's list can be a while behind.
  const number = Number(/\/pull\/(\d+)\s*$/.exec(await gh(create))?.[1]);
  const made = number || (await findPr(gh, login, from))?.number;
  if (!made) throw new Error(`GitHub doesn't show the pull request it opened from ${head}`);
  return { number: made, open: true, there: false };
}

/** Text of a small pull request's, with no word that would close an issue once it lands. */
const closesNone = (text: string, repo: string) => closingOnly(text, repo, 0).text;

/**
 * A small pull request's text. What the engine says is first and the agent's own words last, so that nothing
 * in those can hide or stand in for it. It closes no issue: the big one does.
 */
export function smallBody({ number, body, checks }: PieceRow, repo: string): string {
  const own = closesNone(body, repo).replace(/^#{1,2}(?=\s)/gm, "###");
  return `Part of #${number}. It goes into that ticket's own branch, which becomes one pull request.

## Done criteria and proof
${[...checks, ...EVERY].map((_, i) => `- C${i + 1} \`check\``).join("\n")}

## What it says works
${checks.map((one, i) => `${i + 1}. ${closesNone(one, repo)}`).join("\n")}

## In its author's words
${own || "Nothing more."}
`;
}

/** What the engine asks of every piece, after its own checks. */
export const EVERY = [
  "The change does what its title says, all of it.",
  "Nothing that worked before the change stops working.",
];

/** The ticket's branch as GitHub has it now, null for none, in a mirror that is up to date. */
async function branchNow({ isolation, env }: GitDeps, { repo, branch }: TicketBranch) {
  const { mirror, branch: defaultBranch } = await freshMirror(isolation, repo, env);
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const read = g("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
  return { mirror, defaultBranch, g, now: (await read.catch(() => "")).trim() || null };
}

/** Throws unless the ticket's branch is where iStack left it. */
function asLeft(own: TicketBranch, now: string | null): void {
  if (now === (own.on_github ? own.landed : null)) return;
  throw new Theirs(
    `changed the ticket's own branch ${own.branch}: it is ${now ? `at ${now}` : "gone"}, not at ${own.landed}`,
  );
}

/** Puts the ticket's branch on GitHub, where its first run started, for small pull requests to go into. */
export async function makeBranch(deps: GithubDeps, own: TicketBranch): Promise<void> {
  await serial(mirrorOf(deps.isolation, own.repo), async () => {
    const { mirror, now } = await branchNow(deps, own);
    if (now === own.landed) return; // an engine that died had made it
    asLeft(own, now);
    deps.still();
    await pushFrom(mirror, own.landed, { branch: own.branch, from: null }, deps.env);
  });
}

/** Pushes a piece and opens its pull request, or finds what an engine that died left of that. */
export async function openPiece(
  deps: GithubDeps,
  login: string,
  { piece, own, run }: { piece: PieceRow; own: TicketBranch; run: Attempt },
): Promise<number> {
  const on = { gh: forRepo(deps.gh, piece.repo), still: deps.still };
  const branch = branchOf(piece);
  const tip = piece.tip as string;
  await serial(mirrorOf(deps.isolation, piece.repo), async () => {
    const { mirror, now } = await branchNow(deps, { ...own, branch });
    if (now === tip) return;
    if (now)
      throw new Theirs(`pushed to ${branch}, the branch of small part ${piece.n}. ${LEFT_OUT}`);
    await refuseNamed(deps.isolation, own, tip, deps.env);
    deps.still();
    await pushFrom(mirror, tip, { branch, from: null }, deps.env);
  });
  const file = run.log.replace(/\.log$/, `.piece-${piece.n}.md`);
  await writeFile(file, smallBody(piece, piece.repo), { mode: 0o600 });
  const title = closesNone(piece.title, piece.repo);
  const { number, open } = await openPr(on, login, { head: branch, base: own.branch, title, file });
  if (!open) throw new Theirs(`closed small pull request #${number}`);
  return number;
}

/** Whether the ticket's branch has the piece already, as after an engine that died as it landed it. */
export async function isLanded(deps: GithubDeps, own: TicketBranch, tip: string): Promise<boolean> {
  return serial(mirrorOf(deps.isolation, own.repo), async () => {
    const { g, now } = await branchNow(deps, own);
    if (now && (await isIn(g, tip, now))) return true;
    asLeft(own, now);
    return false;
  });
}

/** Moves the ticket's branch on to a commit of the piece's, or of the whole; only from where iStack left it. */
export async function moveBranch(
  deps: GithubDeps,
  { repo, branch, landed, on_github }: TicketBranch,
  tip: string,
): Promise<void> {
  const mirror = mirrorOf(deps.isolation, repo);
  const from = on_github ? landed : null;
  await serial(mirror, () => {
    deps.still(); // here, for its turn may have been long in coming
    return pushFrom(mirror, tip, { branch, from }, deps.env);
  });
}

/** The pull request of a piece that GitHub was asked to open but never answered for; undefined for none. */
export const findPiece = async (gh: Gh, login: string, piece: PieceRow, base: string) =>
  (await findPr(forRepo(gh, piece.repo), login, { head: branchOf(piece), base }))?.number;

/** Closes a pull request of iStack's that is over. */
export async function closePiece(gh: Gh, repo: string, pr: number): Promise<void> {
  await forRepo(gh, repo)(["pr", "close", String(pr)]);
}

/**
 * The commit the big pull request ends in: `tip`, or an empty one on top when a small one ended in that very
 * commit. CI's runs and `main`'s required checks go by commit, so none may head both. Made the same whoever
 * makes it, so an engine that goes on after one that died pushes the same.
 */
export async function headOfItsOwn(
  { isolation, env }: GithubDeps,
  run: Attempt,
  tip: string,
): Promise<string> {
  const mirror = mirrorOf(isolation, run.repo);
  return serial(mirror, async () => {
    const date = new Date(run.ended_at ?? run.started_at).toISOString();
    const dates = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const g = (...args: string[]) =>
      git(["-C", mirror, ...SAFE, ...args], { ...hardened(env), ...SAVER, ...dates });
    const tree = (await g("rev-parse", `${tip}^{tree}`)).trim();
    const what = "Put the ticket's small pull requests in one";
    const made = (await g("commit-tree", tree, "-p", tip, "-m", what)).trim();
    await g("update-ref", handedRef(run), made);
    return made;
  });
}

/** A ticket's branch as it was found on GitHub. */
export interface Taken extends Pick<TicketBranch, "has_work" | "closed"> {
  /** Its commit; null when there is none. */
  now: string | null;
  /** The pieces that are in it. */
  has: ReadonlySet<PieceRow>;
  /** Those of them that the user merged themselves. */
  merged: ReadonlySet<PieceRow>;
  /** Those whose pull request someone pushed something to that isn't in it. */
  added: ReadonlySet<PieceRow>;
}

/** Those of `pieces` whose commit is in `other`. */
async function within(g: InMirror, pieces: readonly PieceRow[], other: string) {
  const its = new Set<PieceRow>();
  for (const piece of pieces) if (piece.tip && (await isIn(g, piece.tip, other))) its.add(piece);
  return its;
}

/** What the user made of the ticket's branch, and of the big pull request from it, when they sent it on. */
export async function takeBranch(
  deps: GitDeps & Pick<GithubDeps, "gh">,
  login: string,
  own: TicketBranch,
  pieces: readonly PieceRow[],
): Promise<Taken> {
  const big = await findPr(forRepo(deps.gh, own.repo), login, { head: own.branch });
  const closed = big && big.state !== "OPEN" ? big.number : 0;
  const found = await serial(mirrorOf(deps.isolation, own.repo), async () => {
    const { g, now, defaultBranch } = await branchNow(deps, own);
    const none = new Set<PieceRow>();
    if (!now) return { g, now, has_work: false, has: none, had: none };
    const has = await within(g, pieces, now);
    // What iStack had in it already, below other work: GitHub may show those as merged by that alone.
    const had = await within(g, pieces, own.landed);
    const more = await g("rev-list", "--max-count=1", now, `^refs/heads/${defaultBranch}`);
    return { g, now, has_work: more.trim() !== "", has, had };
  });
  const { g, now, has_work, has, had } = found;
  const merged = new Set<PieceRow>();
  const added = new Set<PieceRow>();
  for (const piece of pieces.filter((one) => one.pr && (one.state !== "landed" || one.added))) {
    const { state, baseRefName, headRefOid } = await viewPr(deps.gh, own.repo, piece.pr as number);
    // GitHub says that it went in: squashed or rebased, it did so by other commits.
    if (now && state === "MERGED" && baseRefName === own.branch) merged.add(piece);
    else if (headRefOid !== piece.tip && !(now && (await isIn(g, headRefOid, now))))
      added.add(piece);
  }
  return {
    ...{ now, has_work, added, closed },
    has: new Set([...has, ...merged]),
    merged: new Set([...merged].filter((piece) => !had.has(piece))),
  };
}

/** Moves the ticket's branch on to all of its work, or finds it there. */
export async function pushWhole(deps: GithubDeps, own: TicketBranch, tip: string): Promise<void> {
  await serial(mirrorOf(deps.isolation, own.repo), async () => {
    const { mirror, now } = await branchNow(deps, own);
    if (now === tip) return;
    asLeft(own, now);
    await refuseNamed(deps.isolation, own, tip, deps.env);
    deps.still();
    await pushFrom(mirror, tip, { branch: own.branch, from: now }, deps.env);
  });
}

/** Opens the big pull request from the ticket's branch, or finds it; throws when someone closed it. */
export async function openWhole(
  deps: GithubDeps,
  login: string,
  { own, run }: { own: TicketBranch; run: Attempt },
): Promise<number> {
  const file = run.log.replace(/\.log$/, ".pr-body.md");
  await writeFile(file, own.body ?? "", { mode: 0o600 });
  const title = own.title ?? `Ticket ${own.number}`;
  const on = { gh: forRepo(deps.gh, own.repo), still: deps.still };
  const from = { head: own.branch, after: own.closed };
  const { number, open, there } = await openPr(on, login, { ...from, title, file });
  if (!open) throw new Theirs(`closed or merged pull request #${number}`);
  if (there) {
    deps.still(); // it may have the words of an earlier run
    await on.gh(["pr", "edit", String(number), "--title", title, "--body-file", file]);
  }
  return number;
}
