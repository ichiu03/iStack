// A draft on its way to GitHub, after the user's yes to it: a new ticket through the skill's own script, or
// its ticket's new text, which that yes also approves. Any step can be run again: nothing is written twice.
import type { AlfredDeps } from "../alfred/alfred.ts";
import {
  alreadyFiled,
  type FilingRun,
  labelsAfter,
  readFiled,
  refuseDrafts,
  runScript,
} from "../alfred/filing.ts";
import { changeIssue, type RouteDeps, routeFiled } from "../alfred/issues.ts";
import type { AlfredRequest, Labels } from "../alfred/rows.ts";
import { log, orSay, Shown, scriptFailure } from "../alfred/words.ts";
import type { RoutedTicket } from "../api.ts";
import { approve, waitingOn } from "../conductor/approval.ts";
import { cantStart } from "../conductor/last-try.ts";
import { planStep } from "../conductor/plan.ts";
import { type RoutingInput, routingInput } from "../conductor/route.ts";
import { findSecret } from "../conductor/secrets.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { asRequest } from "./request.ts";
import type { Problem } from "./rows.ts";

const AGAIN = "Press File it again: nothing is filed twice";
const FIRST = "01";

export interface FileDeps extends RouteDeps, Pick<AlfredDeps, "own"> {
  /** Whether this engine can start the work. */
  starts: boolean;
}

/** The number of the issue a problem's new ticket has on GitHub, by its mark; null when it has none. */
async function filedAs(problem: Problem, run: Pick<FilingRun, "gh" | "signal">) {
  const filed = await alreadyFiled(asRequest(problem), run.gh, run.signal);
  return filed[FIRST] ?? null;
}

/** Runs the script; its failure counts only when GitHub, asked, doesn't have the ticket all the same. */
async function create(problem: Problem, request: AlfredRequest, run: FilingRun): Promise<number> {
  const failure = await runScript(request, run, { filed: {} }).then(
    () => null,
    (error: unknown) => error,
  );
  const number = (await readFiled(run.dir))[FIRST];
  if (number !== undefined) return number;
  run.signal.throwIfAborted();
  log(failure);
  const made = await orSay(
    `This may have been filed: GitHub couldn't be asked. ${AGAIN}.`,
    filedAs(problem, run),
  );
  if (made !== null) return made;
  throw new Shown(`Not filed: ${scriptFailure(failure)}. ${AGAIN}.`);
}

/** Files a new ticket, or finds the one an earlier try made. */
async function fileNew(problem: Problem, run: FilingRun): Promise<number> {
  // Any earlier try may have filed it and its number never come back.
  const before =
    problem.tries > 1
      ? await orSay(
          `GitHub couldn't be asked whether it is filed already. ${AGAIN}.`,
          filedAs(problem, run),
        )
      : null;
  return before ?? create(problem, asRequest(problem), run);
}

const plainly = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n/, "")
    .trimEnd();

/** Whether the ticket, as just read back from GitHub, is the draft: word for word, and by its labels. */
export function isDraft(
  store: TicketStore,
  { repo, number, draft, base }: Pick<Problem, "repo" | "number" | "draft" | "base">,
): boolean {
  const ticket = store.ticket(repo, number);
  if (!draft || !base || ticket?.title !== draft.title) return false;
  const labels = Object.entries(labelsAfter(draft, base)) as [keyof Labels, string | null][];
  if (labels.some(([name, label]) => ticket[name] !== label)) return false;
  return plainly(store.body(repo, number)?.text ?? "") === plainly(draft.body);
}

/** Why a changed ticket doesn't even wait for a yes, in words that follow what it reads like now. */
function whyNot(ticket: RoutedTicket | undefined): string {
  if (ticket?.github !== "open") return ", but isn't open for work on GitHub, so it can't start.";
  if (ticket.state !== "needs_user") return ".";
  return `, but can't start. ${cantStart(ticket.route?.reason ?? "")}`;
}

/**
 * Approves the ticket as the user just read it, and has it started; answers what came of that. A ticket
 * whose text on GitHub isn't the draft's word for word, or that nothing can take, waits for them instead.
 */
function startAgain(store: TicketStore, problem: Problem, input: RoutingInput, deps: FileDeps) {
  const { repo, number } = problem;
  const ticket = store.routedTicket(repo, number);
  const reads = `#${number} reads this way now`;
  if (ticket?.state === "approved") return `${reads}, and is approved.`;
  if (ticket?.state !== "awaiting_approval") return `${reads}${whyNot(ticket)}`;
  const waits = `${reads}, and waits for your yes`;
  if (!isDraft(store, problem)) return `${waits}: it was edited on GitHub just now.`;
  // A yes to its text okays no plan: one made of that text since waits to be read.
  const step = planStep(store, ticket);
  if (step === "okay") return `${waits}: its plan is yours to okay.`;
  try {
    const { version } = waitingOn(store, ticket, input);
    approve(store, ticket, version, input, deps.now(), deps.starts);
    if (!deps.starts) return `${reads}, and is approved.`;
    if (step === "build") return `${reads}, and starts again.`;
    return `${reads}. It is high risk, so its agent plans it first, and builds nothing before you okay that.`;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return `${waits}: ${error.message.replace(/^ticket \S+'s /, "its ")}.`;
  }
}

/**
 * Does what the yes to `problem`'s draft said. `made` hears the issue's number as soon as GitHub has the
 * text, so whatever fails after that can't write it again. Answers what the user is told.
 */
export async function fileDraft(
  problem: Problem,
  deps: FileDeps,
  run: FilingRun,
  made: (number: number) => void,
): Promise<string> {
  const { draft, base, number, repo } = problem;
  const secret = findSecret(`${draft?.title}\n${draft?.body}`);
  if (secret) throw new Shown(`Nothing was filed: the draft holds what looks like ${secret}.`);
  await refuseDrafts({ ...deps, gh: run.gh }, { repo, drafts: draft ? [draft] : [] });
  if (!base) {
    const filed = problem.filed ?? (await fileNew(problem, run));
    made(filed);
    await routeFiled(deps, [filed], run);
    return `Filed as #${filed}. It waits for your yes to start.`;
  }
  if (problem.filed === null) {
    const state = () => inStore(deps.storeFile, (store) => store.ticket(repo, number)?.state);
    await changeIssue(asRequest(problem), number, run, state);
    made(number);
  }
  await routeFiled(deps, [number], run);
  const input = await routingInput(deps.registryFile, deps.settingsFile, deps.agents);
  return inStore(deps.storeFile, (store) => startAgain(store, problem, input, deps));
}
