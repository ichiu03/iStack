// What the bar and Alfred's panel show and say, worked out from where he stands. No state and no
// engine calls: those are alfred.ts's.
import type {
  AlfredMessage,
  AlfredPhase,
  AlfredState,
  TicketKey,
} from "../../../engine/src/api.ts";
import type { Piece } from "./bar-words.ts";
import { testsView } from "./named-tests.ts";
import type { AlfredView, BarView, TickView } from "./view.ts";

/** A ticket the user sent back, whose change they are asked for. */
export interface Revising {
  ticket: TicketKey;
  /** "#12" */
  number: string;
  /** How the request before it ended, when this one had to wait for that. */
  after?: string | null;
}

/** A write on its way to the engine. */
export type Pending = "send" | "file" | "cancel";

/** Everything the bar and panel are drawn from. */
export interface Now {
  /** The bar's text. */
  text: string;
  /** Where the engine last said he stands; null until it has. */
  state: AlfredState | null;
  pending: Pending | null;
  /** The user pressed Cancel while a send was on its way: it goes next. */
  cancelling: boolean;
  /** Asked for now, in place of the request the state is about. */
  revising: Revising | null;
  /** To be asked for once Alfred is free. */
  next: Revising | null;
  /** What the user ticked, and the question it is for: another question starts with none. */
  ticks?: { question: string; on: string[] };
  /** Why the user's last press didn't work. */
  trouble: string | null;
  /** Why Alfred can't be read at all. */
  away: string | null;
  hint: string | null;
  /** These drafts have only just taken the place of others: File it waits. */
  unread: boolean;
  /** How many of these drafts, from the first on, have the user's yes: each takes its own. */
  yeses?: number;
  /** He has just filed new tickets, or the user cancelled: the bar says so. */
  news: boolean;
}

/** A message from the bar, as it was sent. */
export interface Sent {
  /** The bar's text. */
  typed: string;
  /** That text, in the pieces the bar has it in. */
  pieces: Piece[];
  /** What was ticked with it, when it answered a question that takes ticks. */
  ticked?: string[] | null;
  /** The ticket it was the first word on what to change in. */
  ticket: number | null;
  /** The request he was on before it, and how many messages of the user's he had. */
  before: { request: string | null; said: number };
}

/** What the user cancelled, for as long as its words may have to be given back. */
export interface Stopped extends Pick<AlfredState, "messages" | "revises"> {
  /** The request the engine was told to cancel. */
  asked: string;
  /** Whether the ticket it was to change goes back as it was, too. */
  undoes: boolean;
  /** The choices the user pressed in answer, which are no words of theirs. */
  chosen: string[];
}

/** What to press when the button may not have started the Mac's dictation. */
export const DICTATE_HINT =
  "If dictation didn't start, press the microphone key, or Control twice. " +
  "Choose the shortcut in System Settings, Keyboard, Dictation.";

const BUSY: readonly AlfredPhase[] = ["thinking", "filing"];
const ACTIVE: readonly AlfredPhase[] = ["thinking", "asking", "drafted", "filing"];
/** What the user can leave, or carry on with: one that failed takes another try. */
const CANCELLABLE: readonly AlfredPhase[] = ["thinking", "asking", "drafted", "failed"];

/** Alfred is on a request that hasn't ended. */
export const active = (state: AlfredState | null) => state !== null && ACTIVE.includes(state.phase);

export const cancellable = (state: AlfredState | null) =>
  state !== null && CANCELLABLE.includes(state.phase);

/** He is changing drafts he has: a cancel leaves those. */
export const redrafting = ({ phase, drafts }: AlfredState) =>
  phase === "thinking" && drafts.length > 0;

/** The question on screen that takes ticks, if that is what he asks. */
const toTick = ({ state, revising }: Now) =>
  revising === null && state?.phase === "asking" && state.question?.kind === "tick_all"
    ? state.question
    : null;

/** What is ticked for that question, in its order; null when no question takes ticks. */
export function ticked(now: Now): string[] | null {
  const question = toTick(now);
  if (!question) return null;
  const on = now.ticks?.question === question.id ? now.ticks.on : [];
  return question.choices.filter((one) => on.includes(one));
}

/** Whether there is anything to send: words, ticks or both. */
export const saysSomething = (now: Now) => now.text.trim() !== "" || !!ticked(now)?.length;

/** Whether the user's text and ticks can go to him now. */
export const canSend = (now: Now) => now.pending === null && saysSomething(now) && !working(now);

/** Whether the drafts can be filed now. */
export const canFile = ({ state, pending, revising, unread }: Now) =>
  pending === null && !(revising || unread) && state?.phase === "drafted" && state.version !== null;

/** The draft File it asks a yes for, of several, by its place; null when the next press files. */
export function yesFor({ state, yeses = 0 }: Now): number | null {
  if (state?.phase !== "drafted" || state.filed.length > 0) return null;
  return state.drafts.length > 1 && yeses < state.drafts.length ? yeses : null;
}

const working = ({ state, revising }: Now) =>
  revising === null && state !== null && BUSY.includes(state.phase);

export function barView(now: Now): BarView {
  return {
    text: now.text,
    placeholder: placeholder(now),
    busy: now.pending === "send" || now.pending === "file" || working(now),
    canSend: canSend(now),
    dictate: { label: "Dictate", hint: now.hint },
    changing: changing(now),
    filed: now.news && now.state ? news(now.state) : null,
  };
}

const news = (state: AlfredState) => ({ text: standing(state) ?? "", numbers: state.filed });

/** The ticket the user's words go to: one just sent back, or the one his request is about. */
function changing(now: Now): string | null {
  const number = typedFor(now);
  return number === null ? null : `#${number}`;
}

/** That ticket's number: what is typed now is for it. */
export function typedFor({ revising, state }: Now): number | null {
  if (revising) return revising.ticket.number;
  return state?.revises && cancellable(state) ? state.revises.number : null;
}

/**
 * The ticket whose change isn't over: while it is filed too, as that can fail and his next words go
 * to it again. What is typed then is for a new request, as the bar says.
 */
export const beingChanged = (now: Now): number | null =>
  typedFor(now) ?? (now.state?.phase === "filing" ? (now.state.revises?.number ?? null) : null);

function placeholder(now: Now): string {
  const { state, next } = now;
  if (typedFor(now) !== null) return besideChip(now);
  switch (state?.phase) {
    case "asking":
      if (next) return `Answer this first; ${next.number} is next`;
      if (toTick(now)) return "Add anything in your own words";
      return state.question?.choices.length ? "Or answer in your own words" : "Type your answer";
    case "drafted":
      if (next) return `Change these drafts, or file them; ${next.number} is next`;
      return "Say what to change, or file it";
    case "failed":
      return "Try again, or cancel";
    default:
      return "Tell Alfred what you want";
  }
}

/** Short, as the chip leaves little room; the chip names the ticket, and the chat the one that is next. */
function besideChip(now: Now): string {
  const { state, revising, next } = now;
  if (revising) return "What should change?";
  switch (state?.phase) {
    case "asking":
      if (next) return "Answer this first";
      if (toTick(now)) return "Add your own words";
      return state.question?.choices.length ? "Or type an answer" : "Type your answer";
    case "drafted":
      return "Say what to change";
    case "failed":
      return "Try again, or cancel";
    default:
      return "Anything else?";
  }
}

const asks = ({ number }: Revising) => `What should change in ${number}?`;

export function alfredView(now: Now): AlfredView {
  const { state, revising, trouble } = now;
  const shared = {
    publicNote: publicNote(state),
    canFile: canFile(now),
    canCancel: canCancel(now),
    filed: state?.filed ?? [],
  };
  if (revising) {
    // His own question, asked here: the engine hears of the change once the user has said it.
    const question = { id: `revise:${revising.number}`, from: "alfred" as const };
    return {
      ...{
        phase: "asking",
        status: status(now, revising.after ?? null),
        choices: [],
        drafts: [],
        error: trouble,
      },
      messages: [{ ...question, text: asks(revising) }],
      ...{ ...shared, fileLabel: "File it" },
    };
  }
  return {
    phase: state?.phase ?? "idle",
    status: status(now, whichDraft(now) ?? (state && standing(state))),
    messages: messages(state),
    choices: state?.phase === "asking" && !toTick(now) ? (state.question?.choices ?? []) : [],
    ticks: ticks(now),
    drafts: drafts(state),
    error: trouble ?? failure(state),
    ...{ ...shared, fileLabel: fileLabel(now), yesFor: yesFor(now) },
  };
}

function ticks(now: Now): TickView[] {
  const [question, on] = [toTick(now), ticked(now)];
  return (question?.choices ?? []).map((choice) => ({
    ...{ choice, on: !!on?.includes(choice), disabled: now.pending !== null },
    recommended: !!question?.recommended?.includes(choice),
  }));
}

function canCancel({ state, pending, revising, cancelling }: Now): boolean {
  if (pending === "send") return !cancelling;
  return pending === null && (revising !== null || cancellable(state));
}

/** One line: what is on its way, else why he can't be read, else where he stands. */
function status(now: Now, stands: string | null): string | null {
  if (now.cancelling || now.pending === "cancel") return "Cancelling…";
  if (now.pending === "send") return "Sending to Alfred…";
  if (now.pending === "file") return "Filing on GitHub…";
  if (now.away) return now.trouble?.includes(now.away) ? null : now.away;
  return [stands, now.next && later(now.next, now.text)].filter(Boolean).join(" ") || null;
}

/** The ticket that waits; what is in the bar is not about it, and goes first. */
const later = ({ number }: Revising, text: string) =>
  `Next${text.trim() ? ", once your text is sent or cleared" : ""}: what to change in ${number}.`;

const list = (numbers: number[]) => numbers.map((number) => `#${number}`).join(", ");

/** Where the request stands, when its messages and drafts don't show it. */
function standing(state: AlfredState): string | null {
  const { phase, filed, revises, drafts } = state;
  switch (phase) {
    case "thinking":
      return thinking(state);
    case "filing":
      return revises ? `Updating #${revises.number} on GitHub…` : "Filing on GitHub…";
    case "filed":
      return done(state);
    case "cancelled":
      return filed.length ? `Cancelled. Already filed: ${list(filed)}.` : "Cancelled.";
    case "drafted":
    case "failed":
      return filed.length ? partly(filed, drafts.length - filed.length) : null;
    default:
      return null;
  }
}

function thinking({ drafts, revises }: AlfredState): string {
  if (drafts.length) return "Alfred is changing the drafts…";
  return revises ? `Alfred is working on #${revises.number}…` : "Alfred is reading the code…";
}

/** "2 tickets filed: #14, #15", or that the ticket sent back is changed. */
function done({ revises, filed }: AlfredState): string {
  if (revises) return `#${revises.number} is updated on GitHub.`;
  return `${filed.length} ${filed.length === 1 ? "ticket" : "tickets"} filed: ${list(filed)}`;
}

function partly(filed: number[], left: number): string {
  const rest = left > 0 ? ` ${left} still to file.` : "";
  return `Filed so far: ${list(filed)}.${rest}`;
}

/** What was said, with what was ticked above the words typed beside it. */
const saidIn = ({ text, ticked = [] }: AlfredMessage) =>
  [...ticked.map((one) => `✓ ${one}`), text].filter(Boolean).join("\n");

/**
 * The conversation, ending with the open question if the engine's messages don't, or with what he is
 * saying now. That is an element of its own, so what he said in the end is new to a screen reader.
 */
function messages(state: AlfredState | null): AlfredView["messages"] {
  if (!state) return [];
  const { phase, question, speaking } = state;
  const said = state.messages.map((one) => ({ from: one.from, text: saidIn(one) }));
  const last = said.at(-1);
  const asked = last?.from === "alfred" && last.text.includes(question?.text ?? "");
  if (phase === "asking" && question && !asked) said.push({ from: "alfred", text: question.text });
  const shown = said.map((one, i) => ({ id: `${state.request}:${i}`, ...one }));
  if (!speaking) return shown;
  return [...shown, { id: `${state.request}:speaking`, from: "alfred", text: speaking }];
}

const drafts = (state: AlfredState | null): AlfredView["drafts"] =>
  (state?.drafts ?? []).map(({ title, goal, reasoning, proof_wanted: wanted, done, tests }, i) => ({
    ...{ id: `${state?.request}:${i}`, title, goal, reasoning, wanted },
    done: done.map(({ id, text, check }) => ({ id, text, check })),
    ...testsView({ tests }),
  }));

/** Why he failed, why the last filing did, or what a cancelled one may have left on GitHub. */
function failure(state: AlfredState | null): string | null {
  if (state?.phase === "failed") return state.error ?? "Alfred stopped before he was done.";
  return state?.phase === "drafted" || state?.phase === "cancelled" ? state.error : null;
}

/** How an ended request ended. */
export const ending = (state: AlfredState | null) => state && (failure(state) ?? standing(state));

/** The draft the user's yes is for, when there are several. */
function whichDraft(now: Now): string | null {
  const at = yesFor(now);
  const drafts = now.state?.drafts ?? [];
  if (at === null) return null;
  const which = `Ticket ${at + 1} of ${drafts.length}: ${drafts[at]?.title}.`;
  return at > 0 ? `Nothing is filed yet. ${which}` : which;
}

function fileLabel(now: Now): string {
  const { state } = now;
  if (!state) return "File it";
  const at = yesFor(now);
  if (at !== null) return `Yes to ${at + 1} of ${state.drafts.length}`;
  if (state.revises) return `Update #${state.revises.number}`;
  const left = state.drafts.length - state.filed.length;
  if (state.filed.length && left > 0) return `File the other ${left}`;
  return left > 1 ? `File all ${left}` : "File it";
}

function publicNote(state: AlfredState | null): string | null {
  if (!state?.public_repo) return null;
  const what = state.drafts.length > 1 ? "these tickets" : "this ticket";
  return `This repo is public: anyone can read ${state.drafts.length ? what : "what is filed"}.`;
}

/** A failed call: the engine's status and its own words, both null when it didn't answer. */
export interface Refusal {
  status: number | null;
  words: string | null;
}

/** Reads what engine-client.ts throws ("Engine answered 409: {"error": …}"), as IPC wraps it. */
export function refusal(error: unknown): Refusal {
  const text = error instanceof Error ? error.message : String(error);
  const [, status, body] = /Engine answered (\d+): ([\s\S]*)$/.exec(text) ?? [];
  if (!status) return { status: null, words: null };
  try {
    const words = (JSON.parse(body ?? "") as { error?: unknown }).error;
    return { status: Number(status), words: typeof words === "string" && words ? words : null };
  } catch {
    return { status: Number(status), words: null };
  }
}

const sentence = (words: string) =>
  `${words.charAt(0).toUpperCase()}${words.slice(1).replace(/[.\s]+$/, "")}.`;

/** The engine's answer to a route it doesn't have. */
const NO_ROUTE = "not found";

/** Why Alfred can't be read or didn't take a press, in plain words. */
export function reason({ status, words }: Refusal): string {
  if (status === null) return "Can't reach Alfred: the engine isn't answering.";
  if (status === 404 && (!words || words === NO_ROUTE)) return "Alfred isn't available yet.";
  if (status === 503) return `Alfred can't work right now.${words ? ` ${sentence(words)}` : ""}`;
  return words ? sentence(words) : "Something went wrong on Alfred's side.";
}

/** What to tell the user when a press didn't work. */
export function troubleWith(kind: Pending, why: string, unanswered: boolean): string {
  // Without an answer, the engine may have done it all the same.
  if (kind === "send") {
    return `${why} Your message ${unanswered ? "may not have arrived" : "wasn't sent"}.`;
  }
  if (kind === "cancel") {
    return `${why} ${unanswered ? "It may not have been cancelled" : "Nothing was cancelled"}.`;
  }
  return unanswered ? `${why} It's safe to press it again: nothing is filed twice.` : why;
}

/** Whether he stands somewhere else `now`: another request, phase, question or version. */
export const moved = (before: AlfredState | null, now: AlfredState) =>
  JSON.stringify(place(before)) !== JSON.stringify(place(now));

const place = (state: AlfredState | null) => [
  state?.request ?? null,
  state?.phase ?? "idle",
  state?.question?.id ?? null,
  state?.version ?? null,
];

/** Whether other drafts have taken the place of the ones the user `saw`. */
export const replaced = (saw: AlfredState | null, now: AlfredState | null) =>
  saw?.phase === "drafted" && now?.phase === "drafted" && moved(saw, now);

/** Whether `now` shows that a message whose answer was lost had arrived. */
export function heard(now: AlfredState, { typed, ticked, before }: Sent): boolean {
  const started = now.request !== null && now.request !== before.request;
  const said = fromUser(now);
  const last = said.at(-1);
  if (!last || !(started || said.length > before.said)) return false;
  // Ticks alone have no words to compare; without either there is nothing to go by.
  const same = ticked?.length && !typed.trim() ? !last.text : reads(last.text, typed);
  return same && sameTicks(last.ticked, ticked);
}

/** Whether both have the same choices ticked, none being the same as not asked. */
export const sameTicks = (one: string[] | null = [], other: string[] | null = []) =>
  JSON.stringify(one ?? []) === JSON.stringify(other ?? []);

/** Whether the engine's `text` is what was `typed`: it has no control characters, and may be cut. */
function reads(text: string, typed: string): boolean {
  const [has, sent] = [text, typed].map((one) => one.replace(/\p{Cc}/gu, " ").trim());
  if (!has || !sent) return false;
  return has === sent || (has.endsWith("…") && sent.startsWith(has.slice(0, -1)));
}

export const fromUser = (state: AlfredState | null) =>
  (state?.messages ?? []).filter((one) => one.from === "user");

/** Whether `now` shows that the cancel was taken: its messages are no longer what he is on. */
export const undone = ({ asked, messages }: Stopped, now: AlfredState): boolean =>
  (now.phase === "cancelled" && now.request === asked) || !startsWith(now.messages, messages);

/**
 * What is still to be settled of that cancel, given where he stands `now`: nothing once it is `sure`,
 * or the request has ended. Drafts can be back as they were while the user cancelled those, too.
 */
export function unsettled(was: Stopped, now: AlfredState, sure: boolean): Stopped | null {
  const goesOn = now.request === was.asked && cancellable(now);
  return goesOn && !sure ? { ...was, messages: now.messages } : null;
}

const startsWith = (all: AlfredState["messages"], first: AlfredState["messages"]) =>
  JSON.stringify(all.slice(0, first.length)) === JSON.stringify(first);

/**
 * What a cancel took out of the conversation: all of it, or a change to drafts that stay as they were.
 * The engine may have had one message more than `was` shows, or have dropped a change before this.
 */
export function cutFrom(was: Stopped, now: AlfredState): AlfredState["messages"] {
  if (now.phase !== "cancelled" || now.request !== was.asked) {
    return startsWith(was.messages, now.messages)
      ? was.messages.slice(now.messages.length)
      : was.messages;
  }
  return now.messages.length > was.messages.length ? now.messages : was.messages;
}

/** What is different `now` from what the user saw; null when nothing is. */
export function whatChanged(saw: AlfredState | null, now: AlfredState): string | null {
  if (!moved(saw, now)) return null;
  if (now.request !== (saw?.request ?? null)) {
    return active(now)
      ? "Alfred is on another request now, shown here."
      : "That request has ended.";
  }
  if (now.phase === "filed") return "This was filed already.";
  if (now.phase === "filing") return "This is being filed already.";
  if (now.phase === "cancelled") return "This was cancelled already.";
  if (now.phase === "drafted") return "The drafts have changed. Read them again first.";
  if (now.phase === "asking") return "Alfred has moved on to another question.";
  return "Alfred has moved on since.";
}
