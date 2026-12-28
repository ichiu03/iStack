// What the preload script exposes to the window as `window.istack`. Types only: the sandboxed
// preload can't load local modules at run time.
import type {
  AgentDraftPick,
  AgentDrafts,
  AgentSwitch,
  ApprovedTicket,
  AutoMergeSetting,
  AutopilotView,
  Board,
  BoardTicket,
  CallAnswer,
  CallsView,
  CatchUpAnswer,
  CleanedLeftovers,
  CloudSetting,
  DailyLimitSetting,
  Effort,
  EvidencePage,
  Leftovers,
  Look,
  LookedAt,
  LookSetting,
  NamesSetting,
  OutsideSetting,
  PlantedSetting,
  PstackView,
  QuestionAnswer,
  ReportWindow,
  ReposView,
  Results,
  ReviewsState,
  Role,
  RolesSetting,
  RoleTerms,
  RoughView,
  RoutedTicket,
  RunDecisions,
  Settings,
  TasteAnswer,
  TastePick,
  TicketKey,
  TryState,
  Voice,
} from "../../engine/src/api.ts";
import type { EngineConnection } from "./engine-client.ts";
import type { AlfredBridge } from "./window/alfred.ts";

export type ConnectionState = ({ ok: true } & EngineConnection) | { ok: false; error: string };

/** An agent's switch, with its name in plain words ("Claude Code"). */
export interface NamedSwitch extends AgentSwitch {
  label: string;
}

export interface IstackBridge extends AlfredBridge {
  connection(): Promise<ConnectionState>;
  getSettings(): Promise<Settings>;
  setVoice(voice: Voice): Promise<Settings>;
  getAgents(): Promise<NamedSwitch[]>;
  setAgent(name: string, enabled: boolean): Promise<NamedSwitch[]>;
  getLook(): Promise<LookSetting>;
  setLook(look: Look): Promise<LookSetting>;
  getNames(): Promise<NamesSetting>;
  /** Saves the whole list; answers it as the engine cleaned it. */
  setNames(names: string[]): Promise<NamesSetting>;
  /** Names the outside reviewer, "" for nobody, once GitHub knows that login; the board says who it is. */
  setOutside(login: string): Promise<OutsideSetting>;
  getAutoMerge(): Promise<AutoMergeSetting>;
  setAutoMerge(on: Voice): Promise<AutoMergeSetting>;
  getCloud(): Promise<CloudSetting>;
  setCloud(on: Voice): Promise<CloudSetting>;
  /** What each of Claude's roles runs on. */
  getRoles(): Promise<RolesSetting>;
  /** Changes a role's model or its effort, from its next run on. */
  setRole(role: Role, change: Partial<RoleTerms>): Promise<RolesSetting>;
  /** The board has the setting itself. */
  setDailyLimit(on: Voice): Promise<DailyLimitSetting>;
  /** The limit for today alone, as the user typed it; null for the usual one again. */
  setTodaysLimit(today: string | null): Promise<DailyLimitSetting>;
  /** The user's yes to the offer of that version, `bed` when they say they're going to bed. */
  autopilotOn(yes: { version: string; bed: boolean }): Promise<AutopilotView>;
  autopilotOff(): Promise<AutopilotView>;
  /** Whether the final check is tested now and then; the board has this too. */
  setPlanted(on: Voice): Promise<PlantedSetting>;
  /** The user has seen that the check passed mistake `id`. */
  seePlanted(id: number): Promise<PlantedSetting>;
  /** The user's word on a newer pstack that waits for it: use it, or leave it. */
  answerPstack(id: number, use: boolean): Promise<PstackView>;
  /** The last report of what the user missed. */
  catchUp(): Promise<CatchUpAnswer>;
  /** Makes a new one, which can take half a minute. The one as the app quits is main's to ask for. */
  makeCatchUp(): Promise<CatchUpAnswer>;
  /** Tells the engine that the user has seen report `id`. */
  seenCatchUp(id: string): Promise<CatchUpAnswer>;
  results(window: ReportWindow): Promise<Results>;
  /** What calls with Alfred have saved and not finished. */
  calls(): Promise<CallsView>;
  /** Keeps what the user typed to an open question of a call, for the call to read. */
  answerCall(answer: CallAnswer): Promise<CallsView>;
  /** The drafts Alfred made of what agents reported. */
  drafts(): Promise<AgentDrafts>;
  /** The user's yes to one. */
  draftFile(pick: AgentDraftPick): Promise<AgentDrafts>;
  draftDrop(draft: { id: string }): Promise<AgentDrafts>;
  /** Has Alfred try again on one he wrote no draft of. */
  draftRetry(draft: { id: string }): Promise<AgentDrafts>;
  /** The user has seen that a ticket covers one already. */
  draftSeen(draft: { id: string }): Promise<AgentDrafts>;
  /** The rough versions and measurements Alfred makes, until the user has seen what came of each. */
  rough(): Promise<RoughView>;
  /** They have seen it, or it is to end, or to be tried again. */
  roughSay(says: "seen" | "stop" | "again", id: string): Promise<RoughView>;
  /** Shows its page in the user's browser. */
  roughOpen(id: string): Promise<void>;
  /** Everything the window shows of the conductor's repo. */
  board(): Promise<Board>;
  /** Syncs GitHub's triage issues and routes them. */
  sync(): Promise<void>;
  /**
   * Approves and starts the work once its undo time has gone (`start.at`). `version` is the one the
   * board showed.
   */
  approve(key: TicketKey, version: string): Promise<ApprovedTicket>;
  unapprove(key: TicketKey): Promise<RoutedTicket>;
  /** `model` is a key under the agent's `models:`, e.g. "default". */
  reassign(key: TicketKey, agent: string, model: string): Promise<RoutedTicket>;
  setTicketEffort(key: TicketKey, effort: Effort): Promise<RoutedTicket>;
  /** Has the agent change the plan the user saw, which `version` says, as `text` asks. */
  changePlan(key: TicketKey, version: string, text: string): Promise<RoutedTicket>;
  /** The user's answer to what an agent asked them about the product. */
  answerQuestion(
    key: TicketKey,
    answer: { attempt: number; place: number } & QuestionAnswer,
  ): Promise<Pick<BoardTicket, "questions">>;
  /** Has the ticket changed to another answer to a question of taste; for merged work, drafts one. */
  pickTaste(key: TicketKey, pick: TastePick): Promise<TasteAnswer>;
  sendBack(key: TicketKey): Promise<RoutedTicket>;
  /** With `undo`, a ticket the user sent back is as it was before; else it is routed anew. */
  requeue(key: TicketKey, undo?: boolean): Promise<RoutedTicket>;
  /** Sends a stopped ticket back for another AI review of its open PR. */
  reviewAgain(key: TicketKey): Promise<RoutedTicket>;
  /** Has a ticket's pull request go on without the outside reviewer's review, or asks for that again. */
  withoutOutside(key: TicketKey): Promise<RoutedTicket>;
  askOutside(key: TicketKey): Promise<RoutedTicket>;
  /** Starts a worker on an approved ticket that has no start of its own. */
  dispatch(key: TicketKey): Promise<void>;
  /** Stops the run going on a ticket; answers once that has ended, which can take a while. */
  stop(key: TicketKey): Promise<RoutedTicket>;
  /** The user's word on work which is nowhere else, a run's copy or what was saved, by its `print` (CopyQuestion). */
  answerCopy(
    key: TicketKey,
    answer: { attempt: number | null; print: string; choice: "keep" | "delete" },
  ): Promise<RoutedTicket>;
  /** What iStack left on this Mac, which can take a while to find. */
  leftovers(): Promise<Leftovers>;
  /** Deletes of what the user was `shown`, by id, what is clean, and what isn't only with a `yes`. */
  cleanLeftovers(ids: { shown: string[]; yes: string[] }): Promise<CleanedLeftovers>;
  /** Ends a pause of automatic reviews. */
  resumeReviews(): Promise<ReviewsState>;
  /** Whether the user has the window in front of them, on a screen that isn't locked. */
  present(): Promise<boolean>;
  /** How long their visit to the page of a ticket that waits for their yes is by now. */
  looked(key: TicketKey, at: LookedAt): Promise<RoutedTicket>;
  /** The done check on PR `pr` of the engine's repo. */
  evidence(pr: number): Promise<EvidencePage>;
  /** Opens PR `pr`'s own version, at commit `head`, on sample data; the board then says how far it is (`trying`). */
  tryStart(pr: number, head: string): Promise<TryState>;
  /** Closes it, and deletes its copy. */
  tryStop(): Promise<TryState>;
  /** The end of the log of the ticket's last run, as the last board read has it. */
  log(key: TicketKey): Promise<string>;
  /** The decision logs of the ticket's runs, the last run's first. */
  decisions(key: TicketKey): Promise<RunDecisions[]>;
  /** The words typed to Alfred and not sent when the app last ran; "" for none. */
  unsent(): Promise<string>;
  /** Keeps them on this Mac for the next time (kept.ts). */
  keepUnsent(text: string): Promise<void>;
  /** The ticket the user last turned to, as "owner/name#7"; "" for none. */
  lastTicket(): Promise<string>;
  keepTicket(id: string): Promise<void>;
}

/** The window's whole bridge: iStack's own repo's, and the way to every other's. */
export interface IstackWindow extends IstackBridge {
  /** Every repo iStack is on or has been, with what waits in each. */
  repos(): Promise<ReposView>;
  /** The same bridge for another repo, "owner/name": nothing it asks can be about any but that one. */
  of(repo: string): IstackBridge;
  /** The repo the user last picked, "owner/name"; empty for iStack's own. */
  shownRepo(): Promise<string>;
  keepShownRepo(repo: string): Promise<void>;
}

/** What the window asks of the app itself, or of the engine about no repo. */
export type AppChannel =
  | "engine:connection"
  | "alfred:dictate"
  | "window:present"
  | "repos:get"
  | "shown:get"
  | "shown:keep";

/** What it asks about one repo: these go out with the repo's name and no other way (preload.cts). */
export type RepoChannel =
  | "settings:get"
  | "planted:set"
  | "planted:seen"
  | "pstack:answer"
  | "settings:voice"
  | "agents:get"
  | "agents:set"
  | "look:get"
  | "look:set"
  | "names:get"
  | "names:set"
  | "outside:set"
  | "auto-merge:get"
  | "auto-merge:set"
  | "cloud:get"
  | "cloud:set"
  | "roles:get"
  | "roles:set"
  | "daily-limit:set"
  | "daily-limit:today"
  | "autopilot:on"
  | "autopilot:off"
  | "catch-up:get"
  | "catch-up:make"
  | "catch-up:seen"
  | "ledger:results"
  | "calls:get"
  | "calls:answer"
  | "drafts:get"
  | "drafts:write"
  | "rough:get"
  | "rough:say"
  | "rough:open"
  | "conductor:board"
  | "conductor:sync"
  | "conductor:decide"
  | "conductor:resume"
  | "conductor:log"
  | "conductor:decisions"
  | "evidence:get"
  | "leftovers:get"
  | "leftovers:clean"
  | "try:start"
  | "try:stop"
  | "alfred:get"
  | "alfred:write"
  | "unsent:get"
  | "unsent:keep"
  | "ticket:last"
  | "ticket:keep";
