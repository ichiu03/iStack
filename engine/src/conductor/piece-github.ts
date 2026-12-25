// What a ticket's small pull requests, and the big one they add up to, are on GitHub and in git: the branches
// the engine pushes from its mirror, always with a lease, and the pull requests it finds before it opens any.
// Nothing here decides or notes anything; pieces.ts does.
import { writeFile } from "node:fs/promises";
import { pieceBranch } from "../../../ci/small-pr.ts";
import type { Attempt } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import {
  freshMirror,
  git,
  hardened,
  type IsolationPlaces,
  isIn,
  mirrorOf,
  pushFrom,
  SAFE,
  SAVER,
  serial,
} from "./isolation.ts";
import type { PieceRow, TicketBranch } from "./piece-rows.ts";
import { handedRef } from "./piece-take.ts";
import { closingOnly } from "./public-text.ts";

export interface GithubDeps {
  gh: Gh;
  isolation: IsolationPlaces;
  env: NodeJS.ProcessEnv;
}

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

/** The pull request from `head` into `base` (any, when left out) that this login opened; undefined for none. */
async function findPr(gh: Gh, login: string, head: string, base?: string) {
  const args = ["pr", "list", "--head", head, ...(base ? ["--base", base] : []), "--state", "all"];
  const text = await gh([...args, "--json", "number,state,isCrossRepository,author"]);
  const ours = (JSON.parse(text) as Listed[]).filter(
    (one) => !one.isCrossRepository && one.author?.login === login,
  );
  return ours.find(({ state }) => state === "OPEN") ?? ours[0];
}

/** Finds the pull request, or opens it; answers its number and whether it is still open. */
async function openPr(
  gh: Gh,
  login: string,
  { head, base, title, file }: { head: string; base?: string; title: string; file: string },
): Promise<{ number: number; open: boolean }> {
  const there = await findPr(gh, login, head, base);
  if (there) return { number: there.number, open: there.state === "OPEN" };
  const into = base ? ["--base", base] : [];
  await gh(["pr", "create", ...into, "--head", head, "--title", title, "--body-file", file]);
  const made = await findPr(gh, login, head, base);
  if (!made) throw new Error(`GitHub doesn't show the pull request it opened from ${head}`);
  return { number: made.number, open: true };
}

/**
 * A small pull request's text. What the engine says is first and the agent's own words last, so that nothing
 * in those can hide or stand in for it. It closes no issue: the big one does.
 */
export function smallBody({ number, body, checks }: PieceRow, repo: string): string {
  const own = closingOnly(body, repo, 0).text.replace(/^#{1,2}(?=\s)/gm, "###");
  return `Part of #${number}. It goes into that ticket's own branch, which becomes one pull request.

## Done criteria and proof
${[...checks, ...EVERY].map((_, i) => `- C${i + 1} \`check\``).join("\n")}

## What it says works
${checks.map((one, i) => `${i + 1}. ${one}`).join("\n")}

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
async function branchNow({ isolation, env }: GithubDeps, { repo, branch }: TicketBranch) {
  const { mirror } = await freshMirror(isolation, repo, env);
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const read = g("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
  return { mirror, g, now: (await read.catch(() => "")).trim() || null };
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
    await pushFrom(mirror, own.landed, { branch: own.branch, from: null }, deps.env);
  });
}

/** Pushes a piece and opens its pull request, or finds what an engine that died left of that. */
export async function openPiece(
  deps: GithubDeps,
  login: string,
  { piece, own, run }: { piece: PieceRow; own: TicketBranch; run: Attempt },
): Promise<number> {
  const gh = forRepo(deps.gh, piece.repo);
  const branch = branchOf(piece);
  const tip = piece.tip as string;
  await serial(mirrorOf(deps.isolation, piece.repo), async () => {
    const { mirror, now } = await branchNow(deps, { ...own, branch });
    if (now === tip) return;
    if (now) throw new Theirs(`pushed to ${branch}, the branch of small part ${piece.n}`);
    await pushFrom(mirror, tip, { branch, from: null }, deps.env);
  });
  const file = run.log.replace(/\.log$/, `.piece-${piece.n}.md`);
  await writeFile(file, smallBody(piece, piece.repo), { mode: 0o600 });
  const { title } = piece;
  const { number, open } = await openPr(gh, login, { head: branch, base: own.branch, title, file });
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
  await serial(mirror, () => pushFrom(mirror, tip, { branch, from }, deps.env));
}

/** Closes a small pull request that is over, if GitHub still has it open; answers whether it had. */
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

/** Moves the ticket's branch on to all of its work, and opens the big pull request from it, or finds it. */
export async function openWhole(
  deps: GithubDeps,
  login: string,
  { own, run, tip }: { own: TicketBranch; run: Attempt; tip: string },
): Promise<number> {
  await serial(mirrorOf(deps.isolation, own.repo), async () => {
    const { mirror, now } = await branchNow(deps, own);
    if (now === tip) return;
    asLeft(own, now);
    await pushFrom(mirror, tip, { branch: own.branch, from: now }, deps.env);
  });
  const file = run.log.replace(/\.log$/, ".pr-body.md");
  await writeFile(file, own.body ?? "", { mode: 0o600 });
  const title = own.title ?? `Ticket ${own.number}`;
  const { number } = await openPr(forRepo(deps.gh, own.repo), login, {
    ...{ head: own.branch, title, file },
  });
  return number;
}
