// Issues as Alfred reads and changes them on GitHub, and what he filed brought back into the store: for
// his requests (alfred.ts) and for the drafts made of what agents report (problems/).
import { requeue, routeTickets, routingInput } from "../conductor/route.ts";
import { inStore } from "../conductor/store.ts";
import { fetchIssue, UNRESOLVABLE } from "../conductor/sync.ts";
import { forRepo, type Gh } from "../gh.ts";
import { CAPS } from "./answer.ts";
import { type FilingRun, type IssueNow, untouched, writeChange, written } from "./filing.ts";
import type { AlfredRequest, Base, Labels } from "./rows.ts";
import { orSay, Shown } from "./words.ts";

/** A change turned down because its issue was edited on GitHub since it was read. */
export class Edited extends Shown {}

/** What talks to GitHub, and stops. */
export type Hands = Pick<FilingRun, "gh" | "signal">;

/** The labels a ticket's section names. */
const labelsOf = ({ type, risk, size, complexity }: Labels): Labels => ({
  ...{ type, risk, size, complexity },
});

/** An issue as GitHub has it now; null when it was deleted there. */
function fetchNow(repo: string, number: number, { gh, signal }: Hands) {
  const bound: Gh = (args) => forRepo(gh, repo)(args, signal);
  const words = `Issue #${number} couldn't be read from GitHub. Is this Mac online, and gh signed in?`;
  const issue = fetchIssue(bound, repo, number).catch((error: Error) => {
    if (UNRESOLVABLE.test(error.message)) return null;
    throw error;
  });
  return orSay(words, issue);
}

/** An issue to read or change: one that is open. */
async function openIssue(repo: string, number: number, hands: Hands) {
  const issue = await fetchNow(repo, number, hands);
  if (!issue) throw new Shown(`Issue #${number} is not on GitHub any more.`);
  if (issue.facts.github === "closed") throw new Shown(`Issue #${number} is closed on GitHub.`);
  return issue;
}

/** The issue a change is made from. */
export async function readBase(repo: string, number: number, hands: Hands): Promise<Base> {
  const { facts, body } = await openIssue(repo, number, hands);
  if (body.length > CAPS.body || facts.title.length > CAPS.title) {
    throw new Shown(`Issue #${number} is too long for Alfred to rewrite. Change it on GitHub.`);
  }
  return { number, title: facts.title, body, labels: labelsOf(facts) };
}

/**
 * Writes the change to its issue, unless that changed since Alfred read it, or the ticket (`state`
 * says where it is) no longer waits for the user.
 */
export async function changeIssue(
  request: AlfredRequest,
  number: number,
  run: FilingRun,
  state: () => string | undefined,
): Promise<void> {
  const [draft, base] = [request.drafts[0], request.base];
  if (!draft || !base) throw new Error("a change with no draft");
  const { facts, body } = await openIssue(request.repo, number, run);
  const now: IssueNow = {
    ...{ title: facts.title, body, labels: labelsOf(facts), triaged: facts.github === "open" },
  };
  if (!written(now, draft) && state() !== "needs_user") {
    throw new Shown(`Nothing was changed: ticket #${number} isn't waiting for you any more.`);
  }
  if (!untouched(now, draft, base)) {
    const what = written(now, draft) ? "Its labels weren't changed" : "Nothing was changed";
    throw new Edited(
      `${what}: #${number} was edited on GitHub since Alfred read it. Tell him to look at it again.`,
    );
  }
  await orSay(
    `GitHub didn't take the change to #${number}. Press File it again: it is written once.`,
    writeChange(request, base, now, run),
  );
}

export interface RouteDeps {
  storeFile: string;
  registryFile: string;
  settingsFile: string;
  repo: string;
  agents: readonly string[];
  now: () => Date;
}

/**
 * Reads the issues back into the store and routes them, so they come to Needs your yes. One the
 * user closed or deleted since is no reason to stop: it has nothing to wait for.
 */
export async function routeFiled(
  { storeFile, registryFile, settingsFile, repo, agents, now: clock }: RouteDeps,
  numbers: number[],
  hands: Hands,
): Promise<void> {
  if (numbers.length === 0) return;
  const read = await Promise.all(numbers.map((number) => fetchNow(repo, number, hands)));
  const input = await routingInput(registryFile, settingsFile, agents);
  inStore(storeFile, (store) => {
    const now = clock();
    const known = (number: number) => store.ticket(repo, number);
    const issues = read
      .filter((issue) => issue !== null)
      .filter(({ facts }) => facts.github !== "closed" || known(facts.number));
    store.transaction(() => {
      for (const { facts, body } of issues) {
        store.upsert(facts, now);
        store.setBody(repo, facts.number, body);
      }
    });
    for (const { facts } of issues) {
      const waits = facts.github !== "closed" && known(facts.number)?.state === "needs_user";
      if (waits) requeue(store, repo, facts.number, now);
    }
    routeTickets(store, repo, input, now);
  });
}
