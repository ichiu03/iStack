// What makes a PR the user's own to settle: it changes tests or checks only they may approve, it is
// risky by the files it really changes, or it can't be undone. Merging by itself (merges.ts) and fixing
// by itself (reviews.ts) both stop there. See docs/architecture.md, "Merging by itself".
import { APPROVAL_LABEL, type LabelEvent } from "../../../ci/test-guard.ts";
import type { TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { guardedChanges, listed, testsWhy, unokayed } from "./okayed-tests.ts";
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
export const LABEL_WHY = `it changes existing tests, ${FOR_LABEL}`;

/** Notes whether the PR's newest commit, `head`, is one iStack didn't put there. Throws as `noteUpdate`. */
export async function noteHead(store: TicketStore, gh: Gh, key: TicketKey, head: string) {
  await noteUpdate(store, gh, key, head);
  store.setOthers(key, !store.isOwnCommit(key, head));
}

/**
 * Notes the PR's commit `head` as iStack's own when it is GitHub's update of the branch that iStack asked
 * for on top of a commit of its own (merges.ts). Throws when GitHub can't be read: nobody knows then.
 */
async function noteUpdate(store: TicketStore, gh: Gh, key: TicketKey, head: string) {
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
 * null when it doesn't. Notes a ticket that turns out to be high risk though its label says less, so
 * that its next run needs a plan (plan.ts). Read from GitHub now. Throws when GitHub can't be read: nobody knows then.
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
  const files = await listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr}/files`);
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
  const risk = await changeRisk(label, files);
  if (risk.level === "high" && risk.raised) store.raiseRisk({ repo, number }, risk.raised);
  const { changes, needs, person } = await guarded(gh, repo, pr, baseRefName, files);
  const approved = person && labels.some(({ name }) => name === APPROVAL_LABEL);
  const one_way = cantBeUndone(store, { repo, pr }, { tickets, body, files });
  // Tests the ticket names are okayed for its agent to change; only the merge still needs the label.
  const okayed = changes.all && unokayed(changes, agreed).length === 0;
  if (needs && !approved && !okayed) return `${testsWhy(changes, agreed)}, ${FOR_LABEL}`;
  return undoable(one_way) ?? risky(risk);
}
