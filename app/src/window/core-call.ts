// What calls with Alfred have saved, on show by itself: read every second with the board, and the
// answers the user types to its open questions. The engine keeps those for the call to read
// (engine/src/calls), so nothing here talks to a call, or knows whether one is on.
import type { CallAnswer, CallIntake, CallsView } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { ago } from "./core-panels.ts";
import type { ProblemsPart } from "./core-problems.ts";
import type { RoughPart } from "./core-rough.ts";
import { refusal, whyNot } from "./core-state.ts";
import type { CallIntakeView, CallQuestionView, CallView, Handlers } from "./view.ts";

/** What was saved longer ago than this comes up folded. */
const FRESH_MS = 24 * 60 * 60_000;

const MOVED = "Your call no longer asks this. Send it if it still counts.";
/** The engine takes no answer for it: nothing there would have the call look. */
const DONE = "Your call is done with this. Say it on the call if it still counts.";

/** What the user is typing to one question, which stays on show for it when the call drops it. */
interface Typing extends CallAnswer {
  sending: boolean;
  error: string | null;
}

export interface CallDeps {
  bridge: Pick<IstackBridge, "calls" | "answerCall">;
  /** The drafts of what agents reported, which show with it. */
  problems?: Pick<ProblemsPart, "view">;
  /** The rough versions Alfred makes, which do too. */
  rough?: Pick<RoughPart, "view">;
  changed(): void;
}

type Reported = ReturnType<ProblemsPart["view"]>;
const NONE: Reported = { reported: [], waiting: [] };
type Made = ReturnType<RoughPart["view"]>;
const NOTHING: Made = { made: [], passed: [], waiting: [], coming: 0 };

type Asked = Omit<CallAnswer, "answer">;
const idOf = ({ intake, job, question }: Asked) => JSON.stringify([intake, job, question]);

const some = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);

/** What the card is called and says it has; `summary`: what the calls left, null for nothing. */
function headOf(summary: string | null, { reported, waiting }: Reported, { made, coming }: Made) {
  const waits = some(waiting.length, "problem").join();
  const making = [
    ...(coming ? [`${coming} being made`] : []),
    ...(made.length > coming ? [`${made.length - coming} made for you`] : []),
  ];
  if (summary !== null) {
    const agents = waits ? [`${waits} from agents`] : [];
    return { name: "Your call", summary: [summary, ...agents, ...making].join(", ") };
  }
  if (!reported.length) return { name: "From Alfred", summary: making.join(", ") };
  return { name: "From your agents", summary: [waits || "Filed", ...making].join(", ") };
}

function summaryOf({ intakes }: CallsView, unsent: number, error: string | null): string {
  const jobs = intakes.flatMap((one) => one.jobs);
  const open = jobs.flatMap((job) => job.questions).filter((one) => one.answer === null);
  const drafts = intakes.flatMap((one) => one.drafts);
  const all = [...some(open.length, "open question"), ...some(drafts.length, "draft")];
  if (all.length) return all.join(", ");
  if (jobs.length) return some(jobs.length, "job").join();
  const answered = intakes.flatMap((one) => one.answered);
  if (answered.length) return `${some(answered.length, "answer").join()} waiting`;
  if (unsent) return `${some(unsent, "answer").join()} not sent`;
  return error ? "Can't be read" : "Nothing to show";
}

/** One question as drawn; `gone`: what to say when the call doesn't ask it any more. */
function questionView(
  asked: Asked,
  answer: string | null,
  typing?: Typing,
  gone: string | null = null,
) {
  const view: CallQuestionView = {
    ...{ id: idOf(asked), text: asked.question, answer },
    ...{ typed: typing?.answer ?? "", sending: typing?.sending ?? false },
    problem: typing?.error ?? gone,
  };
  return view;
}

/** One folder as drawn; `isHere`: the engine still has it as unfinished. */
function intakeView(
  intake: CallIntake,
  isHere: boolean,
  typing: Map<string, Typing>,
  now: number,
): CallIntakeView {
  const left = new Map([...typing].filter(([, one]) => one.intake === intake.id));
  const jobs = intake.jobs.map(({ title, note, questions }) => ({
    ...{ id: title, title, note },
    questions: questions.map(({ text, answer }) => {
      const asked = { intake: intake.id, job: title, question: text };
      const typed = left.get(idOf(asked));
      left.delete(idOf(asked));
      return questionView(asked, answer, typed);
    }),
  }));
  for (const one of left.values()) {
    const row = questionView(one, null, one, isHere ? MOVED : DONE);
    const job = jobs.find(({ title }) => title === one.job);
    if (job) job.questions.push(row);
    else jobs.push({ id: one.job, title: one.job, note: null, questions: [row] });
  }
  return {
    ...{ id: intake.id, saved: `Saved ${ago(now - Date.parse(intake.saved_at))}`, jobs },
    answered: intake.answered,
    drafts: intake.drafts.map(({ number, ...rest }) => ({ id: number, ...rest })),
  };
}

/** The folders on show, and one with nothing left but what the user is typing to it. */
function withTyped({ intakes }: CallsView, typing: Map<string, Typing>, was: CallIntake[]) {
  const ids = new Set([...typing.values()].map((one) => one.intake));
  const gone = was.filter(({ id }) => ids.has(id) && !intakes.some((one) => one.id === id));
  return [...intakes, ...gone.map((one) => ({ ...one, jobs: [], answered: [], drafts: [] }))];
}

export function callPart({ bridge, problems, rough, changed }: CallDeps) {
  let calls: CallsView = { intakes: [], passed: [] };
  let error: string | null = null;
  const typing = new Map<string, Typing>();
  /** Every folder seen, as it last was. */
  const seen = new Map<string, CallIntake>();
  /** The user unfolded it; else it is open while there is something fresh they haven't folded away. */
  let unfolded = false;
  let folded = new Set<string>();
  /** The folders in the order they were last drawn in. */
  let order: string[] = [];
  /** As it was last drawn, which is what the user folds or unfolds. */
  let open = false;

  /** What can be fresh: what each call saved, and each draft that waits. */
  let all: Reported["waiting"] = [];
  const isOpen = (now: number) =>
    unfolded ||
    all.some(({ id, at }) => !folded.has(id) && now - Date.parse(at) < FRESH_MS) ||
    [...typing.values()].some(({ intake }) => !folded.has(intake));

  /**
   * The folders on show, the last saved first. While the user is typing each stays in its place, and a
   * new one goes under them, so that no save moves their field away.
   */
  function onShow(): CallIntake[] {
    const shown = withTyped(calls, typing, [...seen.values()]);
    if (!typing.size) return shown;
    const place = new Map(order.map((id, i) => [id, i]));
    const placeOf = ({ id }: CallIntake) => place.get(id) ?? order.length;
    return shown.toSorted((a, b) => placeOf(a) - placeOf(b));
  }

  function view(
    now: number,
    ticketOf: (number: number) => string | null = () => null,
  ): CallView | null {
    const intakes = onShow();
    order = intakes.map(({ id }) => id);
    const drafts = problems?.view(ticketOf) ?? NONE;
    const { reported, waiting } = drafts;
    const making = rough?.view() ?? NOTHING;
    const { made } = making;
    const passed = [...calls.passed, ...making.passed];
    const left = intakes.length > 0 || passed.length > 0 || error !== null;
    if (!left && !reported.length && !made.length) return null;
    all = [
      ...calls.intakes.map(({ id, saved_at }) => ({ id, at: saved_at })),
      ...waiting,
      ...making.waiting,
    ];
    open = isOpen(now);
    return {
      ...{ open, ...headOf(left ? summaryOf(calls, typing.size, error) : null, drafts, making) },
      ...{ error, passed, reported, ...(made.length && { made }) },
      intakes: intakes.map((one) => {
        const isHere = calls.intakes.some(({ id }) => id === one.id);
        return intakeView(one, isHere, typing, now);
      }),
    };
  }

  let reads = 0;
  /** An answer overtaken by a later read is dropped, so a sent answer's field doesn't come back. */
  function keep(read: number, now: CallsView | null, why: string | null): void {
    if (read !== reads) return;
    const was = JSON.stringify([calls, error]);
    if (now) calls = now;
    for (const one of calls.intakes) seen.set(one.id, one);
    error = why;
    if (JSON.stringify([calls, error]) !== was) changed();
  }

  async function poll(): Promise<void> {
    const read = ++reads;
    try {
      keep(read, await bridge.calls(), null);
    } catch (failed) {
      keep(read, null, refusal(failed)); // unanswered, the window's status says so
    }
  }

  async function send(id: string): Promise<void> {
    const one = typing.get(id);
    if (!one?.answer.trim() || one.sending) return;
    Object.assign(one, { sending: true, error: null });
    changed();
    const { intake, job, question, answer } = one;
    try {
      const now = await bridge.answerCall({ intake, job, question, answer });
      typing.delete(id);
      keep(++reads, now, null);
    } catch (failed) {
      Object.assign(one, { sending: false, error: `Not saved: ${whyNot(failed)}` });
    }
    changed();
  }

  /** The question `id` is asked by, as the engine gave it. */
  function asked(id: string): Asked | undefined {
    const all = calls.intakes.flatMap(({ id: intake, jobs }) =>
      jobs.flatMap(({ title: job, questions }) =>
        questions.map(({ text: question }) => ({ intake, job, question })),
      ),
    );
    return all.find((one) => idOf(one) === id);
  }

  function type(id: string, text: string): void {
    const was = typing.get(id);
    const about = was ?? asked(id);
    if (!about || was?.sending) return;
    const { intake, job, question } = about;
    if (text) typing.set(id, { intake, job, question, answer: text, sending: false, error: null });
    else typing.delete(id);
    changed();
  }

  function fold(): void {
    unfolded = !open;
    folded = new Set(open ? [...onShow(), ...all].map(({ id }) => id) : []);
    changed();
  }

  function unfold(): void {
    unfolded = true;
    changed();
  }

  const handlers = {
    foldCall: fold,
    typeCallAnswer: ({ id, text }) => type(id, text),
    sendCallAnswer: ({ id }) => send(id),
  } satisfies Handlers;

  return { view, poll, unfold, handlers };
}
