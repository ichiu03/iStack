// What makes a PR the user's own to settle: it changes tests or checks only they may approve, it is
// risky by the files it really changes, it loosens a check, or it can't be undone. Merging by itself (merges.ts) and fixing
// by itself (reviews.ts) both stop there. See docs/architecture.md, "Merging by itself".
import { APPROVAL_LABEL, type LabelEvent } from "../../../ci/test-guard.ts";
import type { LoosenedCheck, TicketKey } from "../api.ts";
import { forRepo, type Gh, listed } from "../gh.ts";
import { changedFiles, looseningOf, needsSignOff, onlyWhole } from "./loosening.ts";
import { guardedChanges, testsWhy, unokayed } from "./okayed-tests.ts";
import { type ChangedFile, type ChangeRisk, cantBeUndone, changeRisk } from "./risk.ts";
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
  const changes = await guardedChanges(gh, repo, base, files);
  const needs = changes.guarded.length > 0;
  return { changes, needs, person: needs && (await byPerson(gh, repo, pr)) };
}

/** Why a change of this risk is the user's to merge (docs/vision.md), or null. */
export function risky({ level, raised }: ChangeRisk): string | null {
  if (level === "low" || level === "medium") return null;
  if (level === "high") return `${raised ?? "it is high risk"}, so it waits for you`;
  return "its ticket has no risk label iStack knows, so it waits for you";
}

export const undoable = (oneWay: string | null) =>
  oneWay && `it can't be undone (${oneWay}), so it waits for you`;

export const FOR_LABEL = "so it waits for your tests-approved label";
/** Why a PR waits for the label: the guard says so, or its status says otherwise and is wrong. */
export const LABEL_WHY = labelWhy("it changes existing tests", [], null);

/**
 * Why a PR waits for the label, by what it does to the tests (`testsWhy`): first that it loosens a check
 * and what that takes (`needsSignOff`), which the label doesn't settle, unless `tests` tells of it all.
 */
export function labelWhy(tests: string, checks: LoosenedCheck[], loose: string | null): string {
  const why = `${tests}, ${FOR_LABEL}`;
  return loose && !onlyWhole(checks) ? `${loose}. ${why.replace(/^it/, "It")}` : why;
}

/**
 * Notes the PR's commit `head` as iStack's own when it is GitHub's update of the branch that iStack asked
 * for on top of a commit of its own (merges.ts). Throws when GitHub can't be read: nobody knows then.
 */
export async function noteUpdate(store: TicketStore, gh: Gh, key: TicketKey, head: string) {
  const asked = store.updatedCommits(key);
  if (!asked.length || store.isOwnCommit(key, head)) return;
  const { parents } = JSON.parse(await gh(["api", `repos/${key.repo}/commits/${head}`])) as {
    parents: { sha: string }[];
  };
  const [before] = parents;
  if (parents.length === 2 && before && asked.includes(before.sha)) {
    store.keepOwnCommit(key, head, null);
  }
}

/**
 * Why a PR of the ticket's waits for the user, in plain words, so that no fix of it starts by itself;
 * null when it doesn't. Read from GitHub now. Throws when GitHub can't be read: nobody knows then.
 */
export async function prWaits(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  pr: number,
): Promise<string | null> {
  const label = store.ticket(repo, number)?.risk ?? null;
  const agreed = store.approvedBody(repo, number)?.text;
  const tickets = [agreed, store.body(repo, number)?.text];
  const files = await changedFiles(gh, repo, pr);
  const view = await forRepo(
    gh,
    repo,
  )(["pr", "view", String(pr), "--json", "baseRefName,headRefOid,body,labels"]);
  const {
    baseRefName,
    headRefOid: head,
    body,
    labels = [],
  } = JSON.parse(view) as {
    baseRefName: string;
    headRefOid: string;
    body: string;
    labels?: { name: string }[];
  };
  const { changes, needs, person } = await guarded(gh, repo, pr, baseRefName, files);
  const approved = person && labels.some(({ name }) => name === APPROVAL_LABEL);
  const one_way = cantBeUndone(store, { repo, pr }, { tickets, body, files });
  const { checks } = looseningOf(files, { testChanges: "" });
  const loose = needsSignOff(store, { repo, pr, head }, checks, agreed);
  // Tests the ticket names are okayed for its agent to change, though not to loosen; only the merge
  // still needs the label.
  const okayed = changes.all && unokayed(changes, agreed).length === 0;
  if (needs && !approved && (!okayed || loose))
    return labelWhy(testsWhy(changes, agreed), checks, loose);
  return loose ?? undoable(one_way) ?? risky(await changeRisk(label, files));
}
