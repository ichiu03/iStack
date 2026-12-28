// What the window hands a look, and the only way a look answers. The core (app/src/window/) owns
// state, polling, keys, undo and every engine call; a look (app/src/looks/) turns a View into
// markup and nothing else: no fetches, timers, state or decisions of its own. Types and constants
// only. See docs/plans/app-looks-v1.md, "Decisions".
import type {
  AlfredPhase,
  Category,
  CheckersView,
  Effort,
  Look,
  ReportWindow,
} from "../../../engine/src/api.ts";
import type { VNode } from "./h.ts";

/** A look: its markup for a view. Its CSS is app/static/looks/<id>.css, all under `[data-look=<id>]`. */
export interface LookModule {
  id: Look;
  render(view: View, act: Act): VNode;
}

/** The one thing a look may call, from an event handler. */
export type Act = (intent: Intent) => void;

export type Intent =
  | { do: "select"; ticket: string }
  /** Goes to a group's first ticket. */
  | { do: "openGroup"; category: Category }
  /** Opens a panel, or closes it when it is the open one; null closes any. */
  | { do: "panel"; panel: Panel | null }
  /** On the selected ticket: one of its `actions`. */
  | { do: "ticket"; action: TicketAction }
  | { do: "toggleWhy" }
  | { do: "assign"; choice: string }
  | { do: "ticketEffort"; effort: Effort }
  /** Every keystroke in the box that says what to change in a plan: the core keeps the text. */
  | { do: "typePlan"; text: string }
  /** Sends that text to the plan's agent. */
  | { do: "changePlan" }
  /** Every keystroke in the box for an answer to one of the shown ticket's questions: the core keeps the text. */
  | { do: "typeAnswer"; question: string; text: string }
  /** Answers it: with one of its answers, with what is typed, or by leaving it to its agent. */
  | { do: "answerAgent"; question: string; said: { choice: number } | { decide: true } | "typed" }
  /** Has the shown ticket changed to another answer to a question of taste, by the option's id. */
  | { do: "pickTaste"; option: string }
  | { do: "openLog" }
  /** Opens the decision logs of the selected ticket's runs. */
  | { do: "openDecisions" }
  /** Opens the selected ticket's issue on GitHub. */
  | { do: "openIssue" }
  /** Opens the repository's page on GitHub. */
  | { do: "openRepo" }
  /** Opens the list of repos in the header, or closes it. */
  | { do: "listRepos" }
  /** Picks one from it, by its name. */
  | { do: "showRepo"; repo: string }
  /** The button of the notice; `other` for its second one. */
  | { do: "notice"; other?: true }
  | { do: "resultsWindow"; window: ReportWindow }
  | { do: "setLook"; look: Look }
  | { do: "toggle"; id: string }
  /** The user's own press to turn autopilot on for the tickets it names, or off. */
  | { do: "autopilot"; action: AutopilotAction }
  | { do: "roleModel"; role: string; model: string }
  | { do: "roleEffort"; role: string; effort: Effort }
  /** Every keystroke in the settings' name field: the core keeps the text. */
  | { do: "typeName"; text: string }
  /** Adds the typed name to the list. */
  | { do: "addName" }
  | { do: "removeName"; name: string }
  /** Puts the starting names back. */
  | { do: "startingNames" }
  /** Every keystroke in the field of the outside reviewer's login. */
  | { do: "typeOutsider"; text: string }
  | { do: "saveOutsider" }
  /** Every keystroke in the field of today's own daily limit. */
  | { do: "typeLimit"; text: string }
  | { do: "saveLimit" }
  /** Has today go by the usual daily limit again. */
  | { do: "usualLimit" }
  | { do: "syncNow" }
  /** Asks for a new report of what the user missed. */
  | { do: "makeReport" }
  /** From the report: leaves it for a ticket on the board. */
  | { do: "showTicket"; ticket: string }
  /** From the report: a page on GitHub, one of its own links. */
  | { do: "openLink"; link: string }
  | { do: "resumeReviews" }
  /** On the selected ticket: what becomes of one of its `copies`. */
  | { do: "copy"; attempt: number | null; choice: "keep" | "delete" }
  /** Looks for what iStack left on this Mac. */
  | { do: "findLeftovers" }
  /** Ticks one of them, or takes its tick away: a yes to deleting it though it isn't clean. */
  | { do: "tickLeftover"; id: string }
  /** Deletes the clean ones on the list, and the ticked ones. */
  | { do: "cleanLeftovers" }
  /** From the report: agents work by the pstack before this one again. */
  | { do: "pstackBack"; id: number }
  /** Every keystroke in the bar: the core keeps the text. */
  | { do: "type"; text: string }
  /** Sends the bar's text to Alfred, with what is ticked: a request, an answer, or a change to his drafts. */
  | { do: "send" }
  | { do: "dictate" }
  | { do: "answer"; choice: string }
  /** Ticks one of his `ticks`, or takes its tick away: the core keeps them until `send`. */
  | { do: "tick"; choice: string }
  | { do: "file" }
  | { do: "cancelAlfred" }
  /** The chip's x: what is typed next is no longer about the ticket it names. */
  | { do: "leaveChange" }
  /** Leaves the chat for a ticket he filed. */
  | { do: "showFiled"; number: number }
  /** Folds what the calls saved away, or unfolds it. */
  | { do: "foldCall" }
  /** Every keystroke in the field of open question `id`: the core keeps the text. */
  | { do: "typeCallAnswer"; id: string; text: string }
  | { do: "sendCallAnswer"; id: string }
  /** Shows the drafts made of what a ticket's agent reported, wherever they were folded away. */
  | { do: "showDrafts"; number: number }
  /** Opens a draft an agent's report led to, or closes it. */
  | { do: "openDraft"; id: string }
  | { do: "draft"; id: string; action: DraftAction }
  | { do: "rough"; id: string; action: RoughAction };

/** `open` shows its page. `stop` ends it, or lets it go, for good. `seen`: they have heard what came of it. */
export type RoughAction = "open" | "stop" | "again" | "seen";

/** `file` is the yes. `drop` asks first, which `leave` turns down. `seen`: a ticket covers it already. */
export type DraftAction = "file" | "drop" | "leave" | "retry" | "seen";

/** What the core does for each intent. */
export type Handlers = { [K in Intent["do"]]?: (intent: Extract<Intent, { do: K }>) => unknown };

export type Panel = "alfred" | "results" | "settings" | "log" | "decisions" | "report";

/** `bed` turns it on too, and keeps the Mac awake. */
export type AutopilotAction = "on" | "bed" | "off";

export type TicketAction =
  | "approve"
  | "sendBack"
  /** Lets go of an answer they picked on finished work that waits for them. */
  | "keep"
  | "undo"
  | "run"
  | "stop"
  | "tryAgain"
  | "change"
  | "reviewAgain"
  /** Has its pull request go on without the outside reviewer's review, or asks for that once more. */
  | "withoutOutside"
  | "askOutside"
  | "openPr"
  /** Opens the other pull request that is to be closed or merged before its own. */
  | "openFirst"
  /** Opens the list of the repository's runs on GitHub. */
  | "openRuns"
  /** Opens its pull request's own version on sample data, and closes it. */
  | "tryIt"
  | "closeTry"
  /** Resumes the automatic reviews it waits for. */
  | "resume"
  /** Opens the settings, where the daily limit it can never fit is. */
  | "settings";

export interface View {
  look: Look;
  /** The repository iStack works on, "owner/name"; left out until the board has been read. */
  repo?: string;
  /** What the header has of the other repos; null or left out while there is none, and `repo` stands alone. */
  repos?: RepoSwitch | null;
  /** One line when the engine isn't simply connected, or GitHub's first check may still bring tickets. */
  status: { state: "connecting" | "lost"; text: string } | null;
  /**
   * One thing the user should know, with a button (`{do: "notice"}`), e.g. Resume, or none; where there is a
   * choice, `other` is a second one.
   */
  notice: {
    text: string;
    tone: "info" | "error";
    action: string | null;
    other?: string | null;
  } | null;
  /** Always all four, in this order: needs_yes, working, ready, shipped. The last two are one part. */
  groups: Group[];
  /** Null when there are no tickets at all. */
  ticket: TicketView | null;
  /** While autopilot is on, always in sight with its button that turns it off; else null or left out. */
  autopilot?: AutopilotPill | null;
  panel: Panel | null;
  bar: BarView;
  alfred: AlfredView;
  results: ResultsView;
  settings: SettingsView;
  report: ReportPanelView;
  /** The selected ticket's full log, while the log panel is open. */
  log: { title: string; text: string } | null;
  /** What calls with Alfred have left unfinished; null or left out for nothing. */
  call?: CallView | null;
  /** The decision logs of its runs, while their panel is open. */
  decisions?: DecisionsView | null;
}

/** The repos to pick from: one is on show, and all in the window but its settings and results is about it. */
export interface RepoSwitch {
  open: boolean;
  /** What goes on in the ones that aren't on show; null for nothing. */
  elsewhere: {
    /** "Alfred waits in second"; null when he has nothing going on in any. */
    alfred: string | null;
    /** "2 wait, trouble elsewhere"; null when nothing waits and nothing is wrong. */
    count: string | null;
  } | null;
  /** iStack's own first. */
  rows: RepoRow[];
}

export interface RepoRow {
  /** "owner/name". */
  repo: string;
  shown: boolean;
  /** "2 wait for you, 1 agent at work". */
  says: string;
  /** What is wrong with it, in a sentence; else null. */
  wrong: string | null;
  canPick: boolean;
}

/** It comes by itself and is no panel: it never covers the ticket's buttons or takes focus. */
export interface CallView {
  open: boolean;
  /** "Your call"; "From your agents" or "From Alfred" when no call left anything. */
  name: string;
  /** What there is in it: "2 open questions, 1 draft". */
  summary: string;
  /** Why it couldn't be read; what was read before may still be there. */
  error: string | null;
  intakes: CallIntakeView[];
  /** What was passed over in the drafts folders, and why. */
  passed: string[];
  /** The drafts Alfred made of what agents reported; what is wrong with a ticket comes first. */
  reported: ReportedView[];
  /** The rough versions and measurements Alfred makes; left out for none. */
  made?: MadeView[];
}

/** One of them. */
export interface MadeView {
  id: string;
  title: string;
  /** What it is and where it stands: "A rough version: done". */
  kind: string;
  /** What it waits for or why it can't go on. */
  note: string | null;
  /** What it showed or gave. */
  says: string | null;
  buttons: { action: RoughAction; label: string; main: boolean }[];
  /** Something they pressed is under way. */
  busy: boolean;
  /** Why what they pressed wasn't done. */
  problem: string | null;
}

/** One draft made of what an agent reported, or that agent's words while there is none. */
export interface ReportedView {
  id: string;
  title: string;
  /** What a yes makes of it and where it came from: "A new ticket, from the agent on #12". */
  kind: string;
  /** The ticket whose agent reported it, "#12"; a button to `ticket` (Card.id) while the board has it. */
  from: { number: string; ticket: string | null };
  open: boolean;
  /** What it waits for or what went wrong, or what came of the yes. */
  note: string | null;
  /** What Alfred changed and why. */
  what: string | null;
  /** What the engine reads off it, a line each. */
  facts: string[];
  /** The ticket's whole text as it would read. */
  body: string | null;
  /** The agents' own words, always said to be theirs. */
  said: { who: string; text: string }[];
  buttons: { action: DraftAction; label: string; main: boolean }[];
  /** Something they pressed is under way. */
  busy: boolean;
  /** Why what they pressed wasn't done. */
  problem: string | null;
}

export interface CallIntakeView {
  id: string;
  /** "Saved 2 minutes ago". */
  saved: string;
  jobs: { id: string; title: string; note: string | null; questions: CallQuestionView[] }[];
  /** Typed answers the call has yet to read, to questions it no longer has open. */
  answered: { question: string; answer: string }[];
  drafts: { id: string; title: string; goal: string | null }[];
}

export interface CallQuestionView {
  id: string;
  text: string;
  /** What the user answered, until the call has read it: there is no field then. */
  answer: string | null;
  /** What the user is typing. */
  typed: string;
  /** It is being saved. */
  sending: boolean;
  /** Why it wasn't saved, or that the call no longer asks this. */
  problem: string | null;
}

/** The most the engine takes in one answer (CALL_ANSWER_LENGTH in engine/src/api.ts). */
export const MOST_ANSWER = 2_000;

export interface Group {
  category: Category;
  /** "Needs you", "Working", "Ready to try", "Shipped". */
  label: string;
  /** For shipped: all that ever shipped, which can be more than `cards`. */
  count: number;
  cards: Card[];
  /** For ready: the finished ones that aren't here but under "Needs you"; left out for none. */
  elsewhere?: number;
}

export interface Card {
  /** Stable: the VNode key of its row, and `ticket` of the select intent. */
  id: string;
  /** "#12" */
  number: string;
  title: string;
  selected: boolean;
  /** One short line: "Opus 5.6, low effort", "Starts in a moment", "Stopped". */
  line: string;
  /** A small mark: "Stopped", "Not reviewed", "Waiting for a free slot"; null for none. */
  tag: string | null;
  tone: "normal" | "problem" | "live";
  /** The name of the agent at work on it now; null while nobody is, and for an unnamed one. */
  agent: string | null;
  /** Where its run is, or was: on GitHub's machines or here; left out for a ticket without one. */
  place?: "Cloud" | "Mac";
}

export interface TicketView {
  id: string;
  number: string;
  title: string;
  /** The group it is in. */
  category: Category;
  /** That group's label. */
  where: string;
  goal: string | null;
  reasoning: string | null;
  /** The proof the user wants to see; left out when the ticket doesn't say. */
  wanted?: string;
  done: DoneRow[];
  /** The existing tests a yes to it okays; left out when it names none. */
  tests?: TestsView;
  /** The issue's own text, whenever any of the three sections is missing; else null. */
  text: string | null;
  /** On finished work: what was done, and how far its checks, review and proof got. */
  finished?: string | null;
  /** On finished work: what it does to the tests and checks; null for nothing, or not known yet. */
  checks?: ChecksView | null;
  /** On finished work: how to see it for oneself; null or left out until that has been read. */
  see?: SeeView | null;
  /**
   * On finished work that waits for a yes: what else is risky about it, a sentence each. Its page is then
   * read from top to bottom: `because` first, and `tests` and `checks` among the risky parts. Null or left out for any other.
   */
  review?: { risks: string[] } | null;
  /** What iStack would do, "Recommended: Say yes.", and why; null or left out when it isn't the user's. */
  advice?: { pick: string; why: string } | null;
  /** Why it stopped, or what it waits for; null otherwise. */
  because: string | null;
  /** What its agent reported that waits for the user, on a button to it; null or left out for nothing. */
  reported?: string | null;
  /** That is what iStack recommends, so its button is the one that stands out. */
  reportedFirst?: boolean;
  /** The rough versions it names, on a button each that opens its page; left out for none. */
  rough?: { id: string; label: string }[];
  /** `because` is the user's own doing, so it is said as a note, not as a problem. */
  calm?: boolean;
  /** "Opus 5.6, low effort"; null when no model is chosen. */
  model: string | null;
  why: WhyView | null;
  /** On a high-risk ticket until it is built: the plan the user okays first. Left out for none. */
  plan?: PlanSection | null;
  /** What its agent asked the user about the product, until its work is finished. Left out for none. */
  questions?: QuestionSection | null;
  /** On finished work: the questions of taste its agent answered by itself. Left out for none. */
  taste?: TasteSection | null;
  /** Who builds or built it, then who reviews or reviewed it; empty when nobody named has. */
  agents: AgentView[];
  /** The latest log line while it works; null otherwise. The full log is `openLog`. */
  latest: string | null;
  /** While it works: "4 min, $0.80 so far". */
  spent?: string | null;
  /** Where its run is, or was, in a sentence. */
  place?: string | null;
  /** Its last run is over but has a log to read: `openLog` stands beside `because`. */
  hasLog?: boolean;
  /** What each of the group of fresh agents came to; left out for a ticket that got one. */
  checkers?: CheckersView;
  /** That its work was made without pstack, with its agent's reason; left out for any other. */
  withoutPstack?: string;
  /** That a small part of it got no answer by itself, and why; left out for any other. */
  uncheckedPart?: string;
  /** Once a run has ended: the button for its decision log (`openDecisions`), or that there is none. */
  decisions?: { kept: boolean; text: string } | null;
  /** Its buttons in order, one of them the main one at most; empty while there is nothing to press. */
  actions: ActionButton[];
  /** What just happened ("Approved. Starts in 6 seconds."), shown beside its Undo action. */
  note: string | null;
  /** The same for a screen reader, when `note` counts down: it would be read out every second. */
  still?: string | null;
  /** A write is on its way: buttons are disabled. */
  busy: boolean;
  /** Copies on this Mac that hold work which is nowhere else; left out or empty for none. */
  copies?: CopyView[];
  /** That what iStack made for it couldn't all be deleted, and why. */
  notDeleted?: string | null;
}

export interface CopyView {
  /** The run a copy is of; null for the work its runs saved. */
  attempt: number | null;
  /** What it holds, and the question; or that it is about to go, which has no buttons. */
  text: string;
  /** Where a copy is, so the user can look before they say. */
  path: string | null;
  buttons: { choice: "keep" | "delete"; label: string }[];
}

/** What a change does to the tests and checks: plain facts and its own lines, no word on which is
 * looser. `says` quotes the agent that made it. */
export interface ChecksView {
  intro: string;
  /** Empty when GitHub couldn't say. */
  files: {
    file: string;
    facts: string[];
    /** On the lines while they are folded away, for being many: how many. */
    fold: string | null;
    /** What the lines beside a change are called. */
    beside: { above: string; below: string };
    /** Each null for none; "" is one blank line. */
    changes: Record<"above" | "before" | "after" | "below", string | null>[];
  }[];
  says: string | null;
  /** The page on GitHub with all the pull request changes. */
  link: string;
}

/** A plan and what is asked about it. Its okay is the ticket's Approve. */
export interface PlanSection {
  /** "Molly's plan, in its own words", or "Plan first" while there is none. */
  label: string;
  /** What iStack says of it, a line each; never its agent's words. */
  says: string[];
  /** Its agent's own words; empty while there are none. */
  parts: PlanPart[];
  /** The plan as it wrote it, to open, while `parts` leave some of it out; null else. */
  whole: string | null;
  /** What the user asked to change, while its agent is at that. */
  asked: string | null;
  /** The box to say what to change; null unless the plan waits for the user. */
  form: { text: string; canSend: boolean; busy: boolean } | null;
}

/** What an agent asked the user about the product: some of its work waits for the answer. */
export interface QuestionSection {
  /** "A question for you, in Molly's own words". */
  label: string;
  /** What iStack says goes on meanwhile; null when nothing does. */
  says: string | null;
  questions: AskedQuestion[];
  /** How the user changes what they answered; null while they have answered none. */
  change: string | null;
}

/** One of them. All but the user's answer and the labels iStack gives are its agent's own words. */
export interface AskedQuestion {
  id: string;
  question: string;
  /** What a wrong guess would mean doing again. */
  why: string;
  /** What of the ticket waits for it. */
  waits: string[];
  /** The answers to press, its agent's own first and marked so; empty once it is answered. */
  options: { label: string; mark: string | null }[];
  /** The button that leaves it to the agent, and the box for the user's own words; null once answered. */
  decide: string | null;
  form: { text: string; canSend: boolean; busy: boolean } | null;
  /** What the user said; null until then. */
  answer: string | null;
}

/** The longest answer the box takes: the engine's MOST_ANSWER, as the page loads none of its code. */
export const MOST_ANSWER_TEXT = 2_000;

/** What an agent asked itself about looks or taste, and answered. Nothing waits for the user here. */
export interface TasteSection {
  /** "A question of taste, in Molly's own words". */
  label: string;
  /** What iStack says a pick comes to, or would go on top of; null for nothing. */
  says: string | null;
  questions: TasteQuestion[];
  /** Whether another answer may be picked now. */
  canPick: boolean;
}

export interface TasteQuestion {
  id: string;
  /** Its agent's own words, as the options' labels are. */
  question: string;
  options: TasteOption[];
  /** What became of the user's pick; null when there is nothing to say. */
  note: string | null;
}

export interface TasteOption {
  id: string;
  label: string;
  /** It is what the work has now. */
  on: boolean;
  /** Whose answer it is, when it stands or comes next; null for one that may be picked. */
  mark: string | null;
}

/** The longest change the box takes: the engine's MOST_PLAN_CHANGE, as the page loads none of its code. */
export const MOST_PLAN_TEXT = 4_000;

export interface PlanPart {
  id: "changes" | "breaks" | "proof";
  label: string;
  lines: string[];
  /** What to say in place of `lines` when there are none; else null. */
  missing: string | null;
}

export interface TestsView {
  rows: { path: string; why: string }[];
  /** Why none is listed: what it names can't be read. Null when it can. */
  warning: string | null;
}

export interface DecisionsView {
  title: string;
  /** What stands in for them until they are read, or when no run has left any. */
  waiting: string | null;
  error: string | null;
  /** The last run's first. `note`: why it has no log, or what is missing from it. */
  runs: { id: string; label: string; note: string | null; rows: DecisionView[] }[];
}

/** One decision, in the order they were made. */
export interface DecisionView {
  id: string;
  decision: string;
  /** When, and in which phase of the work. */
  tag: string;
  /** Why, its evidence and its result. */
  facts: { label: string; text: string }[];
}

export interface AgentView {
  role: "builder" | "reviewer";
  /** What goes before the name: "Built by", or "Being built by" while it is at work. */
  label: string;
  name: string;
  working: boolean;
}

export interface DoneRow {
  id: string;
  text: string;
  /** How it is to be checked, when the ticket says. */
  check: string | null;
  /** Null until it is ready to check. `unproven` always says so in `text`. */
  proof: { state: "proved" | "unproven" | "loading"; text: string } | null;
  /** On finished work: how it was checked and what came out, a line for each, with its picture. */
  results?: { text: string; picture?: string }[];
}

/** What to click, type or read to see what finished work does. All its text is text only. */
export interface SeeView {
  lead: string | null;
  /** Whose steps they are, when they are the pull request's own. */
  stepsBy: string | null;
  steps: { do: string; see: string }[];
  /** Commands, each with what it should print. */
  runs: RunView[];
  /** `confirmed`: that GitHub ran it too, in words; null when nobody but the pull request says so. */
  checks: { before: RunView | null; after: RunView | null; confirmed: string | null }[];
  /** What the pull request doesn't say. */
  missing: string | null;
  /** What pressing Try it means, in one line; null when there is nothing to try. */
  risk: string | null;
  /** How far trying it is, or why it didn't open; null when nobody tried. */
  trying: { text: string; tone: "normal" | "live" | "problem" } | null;
}

export interface RunView {
  command: string | null;
  output: string;
}

/** "Why this model": closed until the user opens it. */
export interface WhyView {
  open: boolean;
  text: string;
  /** Changing the agent, model and effort; empty when the ticket is past that. */
  choices: Option[];
  efforts: Option[];
}

export interface Option {
  id: string;
  label: string;
  on: boolean;
}

export interface ActionButton {
  action: TicketAction;
  label: string;
  main: boolean;
  /** Its key: "A", "S" or "Z"; null for none. */
  key: string | null;
}

export interface BarView {
  text: string;
  placeholder: string;
  /** Alfred is working: sending is off, typing isn't. */
  busy: boolean;
  canSend: boolean;
  /** Its button's accessible name, and what to press instead when a button can't start dictation. */
  dictate: { label: string; hint: string | null };
  /** "#12": the ticket that what is typed now goes to change; null or left out for none. */
  changing?: string | null;
  /**
   * For a while after the chat closed by itself: the new tickets, the one that is updated, or that the
   * request is cancelled. Null or left out for none.
   */
  filed?: { text: string; numbers: number[] } | null;
}

export interface AlfredView {
  /** "About octo/demo": which repo he is asked about; left out while there is only one. */
  about?: string;
  phase: AlfredPhase;
  /** "Alfred is reading the code…", "2 tickets filed: #14, #15"; null when there is nothing to say. */
  status: string | null;
  messages: { id: string; from: "user" | "alfred"; text: string }[];
  /** Buttons for his question, his recommendation first; empty for an open one or in voice mode. */
  choices: string[];
  /** In their place when all can be true: checkboxes, sent with the bar's words. Left out for none. */
  ticks?: TickView[];
  drafts: DraftView[];
  error: string | null;
  canFile: boolean;
  /** "File it", or "Yes to 1 of 3": each ticket gets its own yes, and the last one files them. */
  fileLabel: string;
  /** The draft that yes is for, of several, by its place in `drafts`: it is brought into view. */
  yesFor?: number | null;
  /** "This repo is public: anyone can read these tickets."; null when it isn't. */
  publicNote: string | null;
  canCancel: boolean;
  /** The tickets he filed or changed: their numbers in `status` are buttons to them. */
  filed?: number[];
}

export interface TickView {
  choice: string;
  on: boolean;
  /** Marked as his recommendation; never ticked for the user. */
  recommended: boolean;
  /** Its answer is on its way. */
  disabled: boolean;
}

export interface DraftView {
  id: string;
  title: string;
  goal: string;
  reasoning: string;
  /** As TicketView's. */
  wanted?: string;
  done: { id: string; text: string; check: string | null }[];
  /** As TicketView's. */
  tests?: TestsView;
}

export interface ResultsView {
  /** Which repos they are of; left out while there is only one. */
  of?: string;
  window: ReportWindow;
  windows: Option[];
  /** Null while loading, or when nothing has been recorded: then `empty` says so. */
  figures: Figure[] | null;
  /** How long the user looks before a yes, and which of those went wrong later; null while there are none. */
  approvals?: string | null;
  empty: string | null;
}

export interface Figure {
  id: "shipped" | "cost" | "undone" | "review";
  label: string;
  /** "$3.10", "2 of 18", "Not tracked yet". */
  value: string;
  /** "was $4.20 the 30 days before"; null for none. */
  compared: string | null;
}

export interface AutopilotPill {
  /** "Autopilot is on for #7 and #8". */
  text: string;
  /** What it does, in one sentence. */
  says: string;
  busy: boolean;
}

/** Autopilot in the settings: what the user's press would do, or what it does while it is on. */
export interface AutopilotSettings {
  on: boolean;
  /** One plain sentence: which tickets, what merges without the user, what still waits. */
  says: string;
  /** Each ticket (`id` is "#7"), and what becomes of it. */
  tickets: { id: string; title: string; text: string }[];
  notes: string[];
  buttons: { action: AutopilotAction; label: string; main: boolean }[];
  busy: boolean;
  /** Why the last press did nothing. */
  error: string | null;
}

export interface SettingsView {
  /** Which repos they hold for; left out while there is only one. */
  of?: string;
  looks: Option[];
  /** Voice mode, merging by itself, the daily money limit and each agent. */
  toggles: { id: string; label: string; hint: string | null; on: boolean; disabled: boolean }[];
  /** Null or left out until the board has been read. */
  autopilot?: AutopilotSettings | null;
  /** Left out or null until they are read. */
  models?: ModelsView | null;
  names: NamesView;
  /** Beside the daily money limit's switch; null or left out until the board has been read. */
  limit?: LimitView | null;
  /** Null or left out until the board has been read. */
  outsider?: OutsiderView | null;
  leftovers: LeftoversView;
  /** "Checked GitHub 2 minutes ago". */
  synced: string;
  syncing: boolean;
  error: string | null;
}

/** "Clean up old leftovers": first the list of what iStack left on this Mac, then its deletion. */
export interface LeftoversView {
  /** What is being waited for; its buttons are off meanwhile. */
  busy: string | null;
  /** What the last cleaning up did. */
  said: string | null;
  error: string | null;
  /** "7 leftovers, 3.1 GB. 40.2 GB free on this Mac."; null until they were looked for. */
  summary: string | null;
  items: {
    id: string;
    text: string;
    size: string;
    path: string;
    /** Why it isn't clean; else null. */
    note: string | null;
    /** Null for a clean one, which goes without a tick. */
    tick: boolean | null;
  }[];
  /** "iPhone 17, iOS 26.1: 3.0 GB": only listed. */
  simulators: string[];
  findLabel: string;
  /** "Delete 5, 1.2 GB"; null when there is nothing to delete. */
  cleanLabel: string | null;
}

/** What each of Claude's roles runs on, for the user to change. */
export interface ModelsView {
  /** What all of them run on unless the user changes it, and when a change holds. */
  hint: string;
  rows: {
    id: string;
    label: string;
    /** What it covers. */
    hint: string;
    /** "Not the usual Opus 5.6, medium effort"; null while it is the usual. */
    note: string | null;
    models: Option[];
    efforts: Option[];
    disabled: boolean;
  }[];
}

/** A setting of one line, for the user to type and save. */
export interface FieldView {
  /** What the field says: what the user has typed, else what it is now. */
  text: string;
  hint: string;
  canSave: boolean;
  /** Why the last change wasn't made. */
  error: string | null;
}

/** The outside reviewer, "" for nobody; its hint says what naming one does, or what the one named now needs. */
export type OutsiderView = FieldView;

/** The daily limit for today alone, in dollars; its hint says what it goes back to. */
export interface LimitView extends FieldView {
  /** "Back to $200.00"; null while today goes by the usual one. */
  back: string | null;
  /** Something is being saved, so that nothing else can be. */
  busy: boolean;
}

/** The names agents are given, for the user to edit. */
export interface NamesView {
  /** No two the same; empty until they have been read. */
  list: string[];
  /** They are the starting names already, so there is nothing to put back. */
  starting: boolean;
  /** What the user has typed in the name field. */
  text: string;
  canAdd: boolean;
  /** Why the last change wasn't made. */
  error: string | null;
}

/** "What you missed": the button that opens it, and the panel. All its text is text only. */
export interface ReportPanelView {
  /** Its button's accessible name: "What you missed", and that there is a new one. */
  label: string;
  /** There is one the user hasn't seen, with news in it: its button wears a "New" mark. */
  isNew: boolean;
  /** What is being waited for, while a report is made; there is no `report` then. */
  waiting: string | null;
  /** Why a new one couldn't be made; an older `report` may still be there. */
  error: string | null;
  report: ReportView | null;
}

export interface ReportView {
  id: string;
  /** Its one line. */
  summary: string;
  /** "From Dec 20, 6:00 PM to Dec 21, 9:14 AM". */
  period: string;
  /** What in it may be out of date, and why; else null. */
  stale: string | null;
  /** In the order to read them; none is empty. */
  groups: ReportGroup[];
  /** The money spent; null in a report without news. */
  spent: string | null;
}

export interface ReportGroup {
  id:
    | "waiting"
    | "planted"
    | "pstack"
    | "merged"
    | "shipped"
    | "ready"
    | "stuck"
    | "sent_back"
    | "working"
    | "rough";
  label: string;
  entries: ReportEntry[];
}

export interface ReportEntry {
  /** Unique in the report. */
  id: string;
  /** "#12"; what it is, for what has no number: "A rough version:". */
  number: string;
  title: string;
  /** Beside the title: "Dec 21, 9:14 AM"; null for none. */
  tag: string | null;
  /** What it is, in a sentence or two; only on what waits for the user, as the next three are. */
  what: string | null;
  /** What iStack would do, "Recommended: Merge it.", or that it has no recommendation; and why. */
  advice: { pick: string; why: string } | null;
  risk: string | null;
  /** All the user can do about it. */
  todo: string | null;
  /** Why it is there. */
  why: string | null;
  /** The agent's own last words. */
  said: string | null;
  notes: string[];
  /** What a merge went by, folded away until the user opens it. */
  proof: ReportProof | null;
  buttons: ReportButton[];
}

export interface ReportProof {
  done: { id: string; text: string; proved: boolean; proof: string }[];
  /** The review's summary, then what it found. */
  review: string[];
  notes: string[];
}

export interface ReportButton {
  id: "ticket" | "pr" | "issue" | "resume" | "first" | "rough" | "back";
  /** Says which ticket or pull request, as it is read without its entry. */
  label: string;
  intent: Intent;
}

/**
 * The `data-testid`s every look must put on its elements: the one e2e suite finds everything by
 * these, in every look. A button's accessible name must contain the view's `label`; a look's own
 * wording ("Orders up") goes in headings and decoration.
 */
export const IDS = {
  /** The look's outermost element. */
  window: "window",
  /** A button with the repository's full name, always in sight; none while the view has no `repo`. */
  repo: "repo",
  /** With more than one repo, that button opens `repoList`, and holds what waits in the others. */
  repoElsewhere: "repo-elsewhere",
  repoList: "repo-list",
  /** A button in the list, one per repo, with `data-id`, its name, and `aria-current` on the one on show. */
  repoPick: "repo-pick",
  /** The list's last: opens the repo on show on GitHub. */
  repoOpen: "repo-open",
  /** In a panel: which repo, or that it is all of them, what is in it is about. */
  repoOf: "repo-of",
  /** In the header while autopilot is on: a button to the settings, and `autopilotOff`. */
  autopilotPill: "autopilot-pill",
  autopilotOff: "autopilot-off",
  /** In the settings, with `data-on`; in it a ticket has `data-id`, "#7", a button `data-action`. */
  autopilot: "autopilot",
  autopilotSays: "autopilot-says",
  autopilotTicket: "autopilot-ticket",
  autopilotAction: "autopilot-action",
  autopilotError: "autopilot-error",
  status: "status",
  notice: "notice",
  noticeAction: "notice-action",
  noticeOther: "notice-other",
  /** One per group, with `data-category`; holds its label, `groupCount` and its cards. */
  group: "group",
  groupJump: "group-jump",
  groupCount: "group-count",
  /** A button, one per card, with `data-ticket` (Card.id) and `aria-current="true"` when selected. */
  card: "card",
  /** On a card whose ticket an agent is at work on: `agent`, its name alone. */
  cardAgent: "card-agent",
  /** On a card whose ticket has a run: `place`. */
  cardPlace: "card-place",
  /** The selected ticket: an <article> with `data-ticket` and `data-category`. */
  ticket: "ticket",
  ticketTitle: "ticket-title",
  where: "ticket-where",
  goal: "ticket-goal",
  reasoning: "ticket-reasoning",
  /** The proof the user wants to see, in the ticket and in a draft. */
  wanted: "proof-wanted",
  /** One per done item, with `data-proof`: the proof's state, or "none". */
  done: "ticket-done",
  /** One per existing test it changes, in the ticket and in a draft; or why they can't be read. */
  test: "changed-test",
  /** All that is risky about a finished ticket. */
  risky: "ticket-risky",
  testsWarning: "changed-tests-warning",
  text: "ticket-text",
  finished: "ticket-finished",
  /** The tests and checks it changes: one `checksFile` each, then the agent's words. */
  checks: "ticket-checks",
  checksFile: "checks-file",
  checksSays: "checks-says",
  checksLink: "checks-link",
  /** How to see finished work for oneself, and in it how far trying it is, with `data-tone`. */
  see: "ticket-see",
  trying: "ticket-trying",
  /** With `data-id`, the done item's: how it was checked and what came out. */
  doneResults: "ticket-done-results",
  advice: "ticket-advice",
  because: "ticket-because",
  model: "ticket-model",
  /** A button with `aria-expanded`; `whyText`, `choice` and `effort` exist only while it is open. */
  why: "ticket-why",
  whyText: "ticket-why-text",
  /** Buttons with `data-id` and `aria-pressed`. */
  choice: "ticket-choice",
  effort: "ticket-effort",
  /** One per agent, with `data-id`, its role; its label, then its name. */
  ticketAgent: "ticket-agent",
  /** The plan's part of the ticket: one `planSays` per line of iStack's, and its agent's parts. */
  plan: "ticket-plan",
  planSays: "ticket-plan-says",
  /** With `data-id`: "changes", "breaks" or "proof". */
  planPart: "ticket-plan-part",
  planAsked: "ticket-plan-asked",
  planWhole: "ticket-plan-whole",
  /** A labelled <textarea> in a <form> whose submit asks for the change. */
  planText: "ticket-plan-text",
  planChange: "ticket-plan-change",
  /** The questions about the product: one `question` each, with `data-id`. */
  questions: "ticket-questions",
  questionSays: "ticket-questions-says",
  question: "ticket-question",
  questionWhy: "ticket-question-why",
  questionWaits: "ticket-question-waits",
  /** A button per answer, with `data-id`, and one that leaves it to the agent. */
  questionPick: "ticket-question-pick",
  /** A labelled <textarea> in a <form> whose submit sends the answer. */
  questionText: "ticket-question-text",
  questionSend: "ticket-question-send",
  questionAnswer: "ticket-question-answer",
  questionChange: "ticket-question-change",
  /** The questions of taste: one `tasteQuestion` each, with `data-id`. */
  taste: "ticket-taste",
  tasteSays: "ticket-taste-says",
  tasteQuestion: "ticket-taste-question",
  /** An answer, with `data-id`: the one that stands, the user's that comes next, or a button to pick it. */
  tasteNow: "ticket-taste-now",
  tasteNext: "ticket-taste-next",
  tastePick: "ticket-taste-pick",
  tasteNote: "ticket-taste-note",
  latest: "ticket-latest",
  /** Beside `latest`: the time and money so far. */
  spent: "ticket-spent",
  place: "ticket-place",
  openLog: "open-log",
  openDecisions: "open-decisions",
  noDecisions: "no-decisions",
  /** What each of the group of fresh agents came to, and one line of it. */
  checkers: "checkers",
  checker: "checker",
  withoutPstack: "without-pstack",
  uncheckedPart: "unchecked-part",
  openIssue: "open-issue",
  /** One per action, with `data-action`. */
  action: "ticket-action",
  /** role="status". */
  note: "ticket-note",
  /** One per copy the user is asked about, with `data-id`, its run's number. */
  copy: "ticket-copy",
  /** In it, with `data-id`: "keep" or "delete". */
  copyChoice: "ticket-copy-choice",
  notDeleted: "ticket-not-deleted",
  /** The open panel, role="dialog" with an accessible name and `data-panel`; one at a time. */
  panel: "panel",
  panelClose: "panel-close",
  logText: "log-text",
  decisions: "decisions",
  /** One per row of a decision log. */
  decision: "decision",
  /**
   * The bar: a <form> whose submit sends. Its input is a <textarea> in which Enter sends; it grows with
   * its text to six lines, and the panels over the bar make room by `--bar-more` (core-focus.ts).
   */
  bar: "bar",
  input: "bar-input",
  dictate: "bar-dictate",
  dictateHint: "bar-dictate-hint",
  /** In the bar, always in sight while what is typed goes to a ticket: "Changing #12". */
  changing: "bar-changing",
  /** On it: a button that leaves that ticket. */
  leaveChange: "bar-changing-leave",
  /** Beside the microphone; `aria-expanded`. */
  openSettings: "bar-settings",
  send: "bar-send",
  /** In the bar; `aria-expanded`. Its accessible name says when there is a new report. */
  openReport: "bar-report",
  /** On it, while there is a new one. */
  reportNew: "bar-report-new",
  /** Opens the results; on or in the Shipped group. */
  openResults: "open-results",
  /** Reopens Alfred's panel; shown whenever his phase isn't "idle". */
  openAlfred: "open-alfred",
  message: "alfred-message",
  /** In the panel; and by the bar, with the panel closed, while the bar has `filed`. */
  alfredStatus: "alfred-status",
  /** In it, with `data-id`: a button to a ticket he filed. */
  filedTicket: "alfred-filed-ticket",
  answer: "alfred-choice",
  /** A checkbox with `data-id`, its choice; Enter on it sends. Its label says if he recommends it. */
  tick: "alfred-tick",
  draft: "alfred-draft",
  alfredError: "alfred-error",
  publicNote: "alfred-public",
  file: "alfred-file",
  cancel: "alfred-cancel",
  /** Buttons with `data-id` and `aria-pressed`. */
  resultsWindow: "results-window",
  /** With `data-id`. */
  figure: "results-figure",
  approvals: "results-approvals",
  resultsEmpty: "results-empty",
  look: "settings-look",
  /** role="switch" with `data-id` and `aria-checked`. */
  toggle: "settings-toggle",
  /** One per role, with `data-id`; it holds its two <select>s. */
  role: "settings-role",
  roleModel: "settings-role-model",
  roleEffort: "settings-role-effort",
  /** That a role runs on something else than the usual. */
  roleNote: "settings-role-note",
  /** One per name on the list, with `data-id`, the name; it holds its button to remove it. */
  name: "settings-name",
  /** With `data-id`, the name; its accessible name says which one goes. */
  removeName: "settings-name-remove",
  /** A one-line <input> in a <form> whose submit adds it. */
  nameInput: "settings-name-input",
  addName: "settings-name-add",
  startingNames: "settings-names-reset",
  /** role="alert", beside the name field. */
  namesError: "settings-names-error",
  moreRepos: "settings-more-repos",
  outsider: "settings-outsider",
  outsiderHint: "settings-outsider-hint",
  /** A one-line <input> in a <form> whose submit saves it. */
  outsiderInput: "settings-outsider-input",
  saveOutsider: "settings-outsider-save",
  /** role="alert", under that field. */
  outsiderError: "settings-outsider-error",
  limit: "settings-limit",
  /** role="status": it says when another amount counts. */
  limitHint: "settings-limit-hint",
  /** A one-line <input> in a <form> whose submit saves it. */
  limitInput: "settings-limit-input",
  saveLimit: "settings-limit-save",
  usualLimit: "settings-limit-usual",
  /** role="alert", under that field. */
  limitError: "settings-limit-error",
  sync: "settings-sync",
  findLeftovers: "leftovers-find",
  cleanLeftovers: "leftovers-clean",
  /** role="status": what is being done, was done, and is left. */
  leftoversSaid: "leftovers-said",
  /** role="alert". */
  leftoversError: "leftovers-error",
  /** One per leftover, with `data-id`. */
  leftover: "leftover",
  /** A checkbox, on one that isn't clean, with `data-id`. */
  leftoverTick: "leftover-tick",
  /** A <details> that lists the Mac's simulators. */
  simulators: "leftovers-simulators",
  settingsError: "settings-error",
  /** Makes a new one; disabled while it is being made. */
  makeReport: "report-make",
  /** role="status". */
  reportWaiting: "report-waiting",
  /** role="alert". */
  reportError: "report-error",
  /** The report itself, which scrolls in its panel. */
  report: "report",
  reportSummary: "report-summary",
  reportStale: "report-stale",
  /** With `data-id`; holds its entries. */
  reportGroup: "report-group",
  reportEntry: "report-entry",
  /** The recommendation, and why. */
  reportAdvice: "report-advice",
  reportRisk: "report-risk",
  reportTodo: "report-todo",
  /** The <summary> of a merge's proof, with `data-id`, its entry's. */
  reportProof: "report-proof",
  /** With `data-id`, its entry's and the button's. */
  reportButton: "report-button",
  reportSpent: "report-spent",
  /** What the calls saved, folded or open; all of it but `callFold` exists only while it is open. */
  call: "call",
  /** `aria-expanded`; its text has the summary. */
  callFold: "call-fold",
  /** One per job of a call; holds its questions. */
  callJob: "call-job",
  callQuestion: "call-question",
  /** A <textarea> in which Enter sends, with `data-id`, the question's. */
  callInput: "call-input",
  callSend: "call-send",
  /** On a question: what the user answered. */
  callAnswer: "call-answer",
  /** role="alert", on a question. */
  callProblem: "call-problem",
  callDraft: "call-draft",
  /** Where a button to file them would be: that the yes is said on the call. */
  callYes: "call-yes",
  callPassed: "call-passed",
  callError: "call-error",
  /** One per draft of what an agent reported, with `data-id`; all but its fold only while it is open. */
  reported: "reported",
  /** With `data-id`; `aria-expanded`. */
  reportedFold: "reported-fold",
  /** With `data-id`: to the ticket whose agent reported it. */
  reportedFrom: "reported-from",
  reportedNote: "reported-note",
  reportedWhat: "reported-what",
  reportedFacts: "reported-facts",
  reportedBody: "reported-body",
  reportedSaid: "reported-said",
  /** One per button, with `data-id` and `data-action`. */
  reportedAction: "reported-action",
  /** role="alert". */
  reportedProblem: "reported-problem",
  /** On a ticket's page: a button to the drafts its agent's report led to. */
  openDrafts: "ticket-drafts",
  /** One per rough version or measurement Alfred makes, with `data-id`. */
  made: "made",
  madeKind: "made-kind",
  madeNote: "made-note",
  madeSays: "made-says",
  /** One per button, with `data-id` and `data-action`. */
  madeAction: "made-action",
  /** role="alert". */
  madeProblem: "made-problem",
  /** On a ticket's page, with `data-id`: opens a rough version it names. */
  openRough: "ticket-rough",
} as const;
