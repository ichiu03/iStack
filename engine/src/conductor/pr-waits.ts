// What makes a PR the user's own to settle: it changes tests or checks only they may approve, it can't
// be undone (`alwaysAsks`: both whatever the switches say), or it is risky by the files it really
// changes. Merging by itself (merges.ts) and fixing by itself (reviews.ts) both stop there. See
// docs/architecture.md, "What always asks the user".
import { APPROVAL_LABEL, type LabelEvent } from "../../../ci/test-guard.ts";
import type { TicketKey } from "../api.ts";
import { forRepo, type Gh, listed } from "../gh.ts";
import { changedFiles, guardedChanges, testsWhy, unokayed } from "./okayed-tests.ts";
import {
  type ChangedFile,
  type ChangeRisk,
  cantBeUndone,
  changeRisk,
  leftOut,
  rulesOf,
} from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** Whether a person put `tests-approved` on last: a workflow of the PR's own could add it too. */
async function byPerson(gh: Gh, repo: string, pr: number): Promise<boolean> {
  const events = await listed<LabelEvent>(gh, `repos/${repo}/issues/${pr}/events`);
  const last = events
    .filter((one) => one.event === "labeled" && one.label?.name === APPROVAL_LABEL)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .at(-1);
  return last?.actor?.type === "User";
}

/**
 * What a PR into `base` with these files needs the label for, by the guard's own rule, and whether a
 * person put it on last. Whether it is still on is for the last look at the PR.
 */
export async function guarded(
  gh: Gh,
  repo: string,
  pr: number,
  base: string,
  files: ChangedFile[],
) {
  const changes = await guardedChanges(gh, { repo, pr, base }, files);
  const needs = changes.guarded.length > 0;
  return { changes, needs, person: needs && (await byPerson(gh, repo, pr)) };
}

/** Why a change of this risk is the user's to merge (docs/vision.md), or null. */
export function risky({ level, raised }: ChangeRisk): string | null {
  if (level === "low" || level === "medium") return null;
  if (level === "high") return `${raised ?? "it is high risk"}, so it waits for you`;
  return "its ticket has no risk label iStack knows, so it waits for you";
}

export const FOR_LABEL = "so it waits for your tests-approved label";
/** Why a PR waits for the label when all that is known is that the guard asks for it. */
export const LABEL_WHY = `the test-change guard asks for your yes, ${FOR_LABEL}`;

/** Who makes the commits that GitHub makes itself. */
const GITHUB = "web-flow";

/** A PR's newest commit, and the branch it goes into. */
export interface Head {
  headRefOid: string;
  baseRefName: string;
}

/** Notes whether the PR's newest commit is one iStack didn't put there. Throws as `noteUpdate`. */
export async function noteHead(store: TicketStore, gh: Gh, key: TicketKey, now: Head) {
  store.setOthers(key, !(await isOurs(store, gh, key, now)));
}

/** Whether the PR's newest commit is iStack's own, GitHub's update that iStack asked for included. Throws as `noteUpdate`. */
export async function isOurs(store: TicketStore, gh: Gh, key: TicketKey, now: Head) {
  await noteUpdate(store, gh, key, now);
  return store.isOwnCommit(key, now.headRefOid);
}

/** Why a PR isn't merged whose ticket no longer says what the user said yes to. */
export const CHANGED =
  "its ticket changed since you said yes, so it waits: put its old text back, or merge it yourself if it still fits";

/** Why a PR that ends in a commit iStack didn't put there is the user's to merge. */
export const PUSHED = "you pushed to it, so merging waits for your yes";

/** What `alwaysAsks` goes by. */
export interface Asked {
  repo: string;
  pr: number;
  tests: Awaited<ReturnType<typeof guarded>>;
  labels: { name: string }[];
  /** The guard's own status asks for the label, whatever the files say. */
  guard?: boolean;
  /** The ticket as the user approved it, and as it is now. */
  agreed: string | null | undefined;
  now: string | null | undefined;
  /** The PR's description. */
  body: string;
  files: ChangedFile[];
}

export interface AlwaysAsks {
  /** Why the PR waits for the user, whatever else is on: the first of the reasons below, or null. */
  why: string | null;
  /** It waits for the user's `tests-approved` label. */
  label: boolean;
  /** Why it does, or would. */
  label_why: string;
  /** Why it can't be undone (`cantBeUndone`), or null. */
  one_way: string | null;
  /** Why it waits for that, or because nobody can tell; null for neither. */
  final: string | null;
}

/**
 * The one place that says a PR waits for the user whatever the switches say: it changes existing tests,
 * deletes data, deploys, force-pushes or messages other people, or GitHub doesn't show enough of it to
 * tell. Everything that settles a PR without the user asks this first. A switch may pass over what is
 * `risky`, never this.
 */
export function alwaysAsks(store: TicketStore, asked: Asked): AlwaysAsks {
  const { repo, pr, tests, labels, guard = false, agreed, now, body, files } = asked;
  const approved = tests.person && labels.some(({ name }) => name === APPROVAL_LABEL);
  const label = guard || (tests.needs && !approved);
  const label_why = tests.needs ? `${testsWhy(tests.changes, agreed)}, ${FOR_LABEL}` : LABEL_WHY;
  const one_way = cantBeUndone(store, { repo, pr }, { tickets: [agreed, now], body, files });
  const left = leftOut(files);
  const unknown =
    left && `${left}, and iStack can't tell whether it can be undone, so it waits for you`;
  const final = one_way ? `it can't be undone (${one_way}), so it waits for you` : unknown;
  return { why: label ? label_why : final, label, label_why, one_way, final };
}

/** Whether a PR's newest commit is GitHub's update of its branch on top of one of `before`: a merge that GitHub
 * made, not the user, of the base branch into it, not of anything else that they have. */
export async function isUpdate(
  gh: Gh,
  repo: string,
  { headRefOid, baseRefName }: Head,
  before: string[],
) {
  const ask = async (path: string) => JSON.parse(await gh(["api", `repos/${repo}/${path}`]));
  const { parents, committer } = (await ask(`commits/${headRefOid}`)) as {
    parents: { sha: string }[];
    committer: { login: string } | null;
  };
  const [first, second] = parents;
  if (
    committer?.login !== GITHUB ||
    parents.length !== 2 ||
    !first ||
    !second ||
    !before.includes(first.sha)
  )
    return false;
  const path = `compare/${second.sha}...${encodeURIComponent(baseRefName)}`;
  return ((await ask(path)) as { behind_by: number }).behind_by === 0;
}

/**
 * Notes the PR's newest commit as iStack's own when it is GitHub's update of the branch that iStack asked
 * for on top of a commit of its own (merges.ts). Throws when GitHub can't be read: nobody knows then.
 */
export async function noteUpdate(store: TicketStore, gh: Gh, key: TicketKey, now: Head) {
  const head = now.headRefOid;
  const asked = store.updatedCommits(key);
  if (!asked.length || store.isOwnCommit(key, head)) return;
  if (await isUpdate(gh, key.repo, now, asked)) store.keepOwnCommit(key, head, null);
}

/** What a PR of the ticket's changes and how risky that is, read from GitHub now; high is noted. */
export async function realRisk(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  pr: number,
) {
  const files = await changedFiles(gh, repo, pr);
  const label = store.ticket(repo, number)?.risk ?? null;
  const risk = await changeRisk(label, files, await rulesOf(gh, repo));
  if (risk.level === "high" && risk.raised) store.raiseRisk({ repo, number }, risk.raised);
  return { ...risk, files };
}

/**
 * Why a PR of the ticket's waits for the user, in plain words, so that no fix of it starts by itself;
 * null when it doesn't. Notes a ticket that turns out to be high risk though its label says less, so
 * that its next run needs a plan (plan.ts). Read from GitHub now. Throws when GitHub can't be read: nobody knows then.
 */
export async function prWaits(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  pr: number,
): Promise<string | null> {
  const agreed = store.approvedBody(repo, number)?.text;
  const now = store.body(repo, number)?.text;
  const { files, ...risk } = await realRisk(store, gh, { repo, number }, pr);
  const view = await forRepo(
    gh,
    repo,
  )(["pr", "view", String(pr), "--json", "baseRefName,body,labels"]);
  const {
    baseRefName,
    body,
    labels = [],
  } = JSON.parse(view) as {
    baseRefName: string;
    body: string;
    labels?: { name: string }[];
  };
  const tests = await guarded(gh, repo, pr, baseRefName, files);
  const asks = alwaysAsks(store, { repo, pr, tests, labels, agreed, now, body, files });
  // Tests the ticket names are okayed for its agent to change; only the merge still needs the label.
  const okayed = tests.changes.all && unokayed(tests.changes, agreed).length === 0;
  if (asks.label && !okayed) return asks.label_why;
  // Going on is no merge: autopilot has the user's yes to that, whatever the risk.
  const goes = risk.level === "high" && store.isCovered({ repo, number });
  return asks.final ?? (goes ? null : risky(risk));
}
