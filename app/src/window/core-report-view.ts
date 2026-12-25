// "What you missed" as the looks draw it: the engine's catch-up report (engine/src/api.ts, CatchUp)
// in the order to read it, in plain words. Pure.
import type {
  BoardTicket,
  CatchUp,
  CatchUpMerged,
  CatchUpReady,
  CatchUpRough,
  CatchUpSetback,
  CatchUpSpent,
  CatchUpTicket,
  CatchUpWaiting,
  PaidBy,
  TasteView,
  TicketState,
} from "../../../engine/src/api.ts";
import { when } from "./core-checks.ts";
import { asksOfCopy } from "./core-leftovers.ts";
import { quoted as inQuotes, plainProof } from "./core-names.ts";
import { missGroup } from "./core-planted.ts";
import { pstackGroup } from "./core-pstack.ts";
import { idOf, type State } from "./core-state.ts";
import type {
  ReportButton,
  ReportEntry,
  ReportGroup,
  ReportPanelView,
  ReportProof,
  ReportView,
} from "./view.ts";

/** The state a ticket waits in, by what it waits for: with any other, it has moved on. */
const WAITS_IN: Record<Exclude<CatchUpWaiting["for"], "copy" | "main">, TicketState[]> = {
  ...{ yes: ["awaiting_approval"], stopped: ["needs_user"], sent_back: ["needs_user"] },
  ...{ check: ["in_review"], label: ["in_review"], resume: ["in_review"], clash: ["in_review"] },
  unproven: ["in_review"],
  limit: ["approved", "in_review"],
  question: ["approved", "running"],
};

/** Where a ticket that waited, or was ready to merge, has got to since the report. */
const SINCE: Record<TicketState, string> = {
  new: "It has gone back in line since this report.",
  awaiting_approval: "It waits for your yes now.",
  needs_user: "It has stopped since this report.",
  approved: "You said yes to it since this report.",
  running: "Work on it has started since this report.",
  in_review: "Its pull request is open now.",
  merged: "Merged since this report.",
};

/** The report there is to read, if the user hasn't seen it and something happened in it. */
export function unread({ report }: State): CatchUp | null {
  const { last } = report;
  return last && !last.seen && !last.empty ? last : null;
}

/** Whether to tell the user of it: not while they are looking at it. */
export const hasNews = (state: State): boolean =>
  state.panel !== "report" && !state.report.making && unread(state) !== null;

const usd = (dollars: number): string => `$${dollars.toFixed(2)}`;

/** What dollars are, in words. */
const PAID: Record<PaidBy, string> = {
  plan: "plan usage, not real money",
  money: "real money",
  unknown: "iStack can't tell if this is plan usage or real money",
};

/** Money that was spent, and whether it is plan usage or real money. */
function paid({ usd: all, by }: CatchUpSpent): string {
  const parts = (["plan", "money", "unknown"] as const).filter((one) => usd(by[one]) !== usd(0));
  const [only] = parts;
  if (!only) return `Spent: ${usd(all)} in this time.`;
  if (parts.length === 1) return `Spent: ${usd(all)} in this time (${PAID[only]}).`;
  const each = parts.map((one) => `${usd(by[one])} ${PAID[one]}`);
  return `Spent: ${usd(all)} in this time (${each.join("; ")}).`;
}

function spent({ spent: all }: CatchUp): string {
  const { today_usd, daily_limit_usd } = all;
  const limit = daily_limit_usd === null ? "" : `, of your ${usd(daily_limit_usd)} daily limit`;
  return `${paid(all)} Today so far: ${usd(today_usd)}${limit}.`;
}

const onBoard = (state: State, { number }: CatchUpTicket): BoardTicket | undefined =>
  state.board?.tickets.find((one) => one.number === number);

/** Its ticket, when the board has it, and its pages on GitHub. */
function buttons(state: State, one: CatchUpTicket & Pick<CatchUpWaiting, "first">): ReportButton[] {
  const { number, link, pr, pr_link, first } = one;
  const ticket = onBoard(state, one);
  const all: ReportButton[] = [];
  if (ticket) {
    const intent = { do: "showTicket", ticket: idOf(ticket) } as const;
    all.push({ id: "ticket", label: `Show ticket #${number}`, intent });
  } else {
    const intent = { do: "openLink", link } as const;
    all.push({ id: "issue", label: `Open ticket #${number} on GitHub`, intent });
  }
  if (pr !== null && pr_link !== null) {
    const intent = { do: "openLink", link: pr_link } as const;
    all.push({ id: "pr", label: `Open pull request #${pr}`, intent });
  }
  if (first) {
    const intent = { do: "openLink", link: first.link } as const;
    all.push({ id: "first", label: `Open pull request #${first.pr}`, intent });
  }
  return all;
}

type Told = Partial<Omit<ReportEntry, "id" | "number" | "title">>;

/**
 * The questions of taste on its work, in its agent's words and never as iStack's. A report never changes, so
 * one the user has picked another answer to since is left out.
 */
function tastes(state: State, one: CatchUpTicket): string[] {
  const open = ({ current, picked }: TasteView) => current === 0 && picked === undefined;
  const now = onBoard(state, one);
  const asked = (one.taste ?? []).filter(
    ({ attempt, place }) =>
      !now || now.taste?.some((q) => q.attempt === attempt && q.place === place && open(q)),
  );
  return asked.map(({ question, options: [own, ...others], by, asked }) => {
    const said = `“${question}” Its pick: “${own}”. The others: “${others.join("”, “")}”.`;
    return `A question of taste, in ${by ? `${by}'s` : "its agent's"} own words: ${said} ${asked ? "You were asked it: merge the work to keep that pick." : "Nothing waits for you here."}`;
  });
}

const entry = (state: State, one: CatchUpTicket, id: string, more: Told): ReportEntry => ({
  ...{ id, number: `#${one.number}`, title: one.title, tag: null, what: null, advice: null },
  ...{ risk: null, todo: null, why: null, said: null, proof: null },
  ...{ buttons: buttons(state, one), ...more },
  notes: [
    ...(more.notes ?? []),
    ...(one.without_pstack ? [one.without_pstack] : []),
    ...tastes(state, one),
  ],
});

/** What an agent or a reviewer said, never as iStack's own words. */
function quoted({ said, reviewer_said }: Pick<CatchUpSetback, "said" | "reviewer_said">) {
  if (said) return `The agent's own words: ${inQuotes(said)}`;
  return reviewer_said && `The reviewer's own words: ${inQuotes(reviewer_said)}`;
}

/** What iStack would do about something that waits, and why. */
export const adviceOf = ({ recommended: { pick, why } }: CatchUpWaiting) => ({
  pick: pick === null ? "No recommendation:" : `Recommended: ${pick}`,
  why,
});

/** Whether the board still lists it for the same thing. */
const stillWaits = ({ board }: State, one: CatchUpWaiting) =>
  board?.waiting.some((now) => now.number === one.number && now.for === one.for);

/** The same of one that asked about a copy. */
function settled(state: State, one: CatchUpWaiting): string | null {
  const ticket = onBoard(state, one);
  const asks = !state.board || (ticket && asksOfCopy(ticket));
  return asks ? null : "It has been settled since this report.";
}
const mainOver = ({ board }: State): string | null =>
  board && !board.main ? "That is over: nothing is wrong with main now." : null;

/** Where a ticket that waited has got to since, null while it still waits. */
function movedOn(state: State, one: CatchUpWaiting): string | null {
  const wants = one.for;
  if (wants === "copy") return settled(state, one);
  if (wants === "main") return mainOver(state);
  const now = onBoard(state, one)?.state;
  if (now && !WAITS_IN[wants].includes(now)) return SINCE[now];
  if (wants === "resume" && state.board?.reviews.state !== "paused")
    return "Its review waited while automatic reviews were paused.";
  const held = wants === "clash" || wants === "limit" || wants === "unproven";
  return now && held && !stillWaits(state, one) ? "It goes on since this report." : null;
}

/** What waited when the report was made, as the board has it now: the report itself never changes. */
function waiting(state: State, one: CatchUpWaiting, id: string): ReportEntry {
  const { for: wants, not_merged, what, goal, risk, why, todo } = one;
  const since = movedOn(state, one);
  if (since) return entry(state, one, id, { why: since });
  return entry(state, one, id, {
    ...{ what: goal ? `${what} ${goal}` : what, advice: adviceOf(one), todo: `You can: ${todo}` },
    ...{ risk: `Risk: ${risk ?? "not known, as its ticket has no risk label"}` },
    ...{ why: why === one.recommended.why ? null : why, said: quoted(one) },
    notes: [...one.notes, ...(not_merged === null ? [] : [not_merged]), ...unasked(one)],
    ...(wants === "resume" && { buttons: [resume(one), ...buttons(state, one)] }),
  });
}

const resume = ({ number }: CatchUpWaiting): ReportButton => ({
  ...{ id: "resume", label: `Resume reviews, for #${number}` },
  intent: { do: "resumeReviews" },
});

const unasked = ({ unasked: said }: CatchUpTicket): string[] => (said ? [said] : []);

/** A PR iStack merges by itself, or where it has got to since. */
function ready(state: State, one: CatchUpReady): Told {
  const now = onBoard(state, one)?.state;
  if (now && now !== "in_review") return { why: SINCE[now] };
  return { tag: one.risk && `${one.risk} risk`, why: one.why, notes: [one.next, ...unasked(one)] };
}

function proof({ done, review, notes }: CatchUpMerged): ReportProof {
  return {
    done: done.map(({ id, text, status, why, proof: found }) => {
      const names = found.map((one) => one.name).join(", ");
      const proved = status === "proven";
      const by = names ? `Proved by ${names}` : "Proved";
      return { id, text, proved, proof: proved ? by : `Not proven: ${plainProof(why)}` };
    }),
    review: [review.summary, ...review.findings.map((one) => `${one.severity}: ${one.title}`)],
    notes,
  };
}

const mergedTag = ({ at, risk }: CatchUpMerged): string =>
  risk ? `${when(at)}, ${risk} risk` : when(at);

/** What went wrong with a ticket, and where it is now. */
const setback = (one: CatchUpSetback): Told => ({
  ...{ tag: when(one.at), why: one.why, said: quoted(one), notes: [`Now: ${one.doing}`] },
});

/** What Alfred made, or why he can't go on with it, told of nowhere else yet. */
function made({ id: rough, kind, title, page, state, says, at }: CatchUpRough, id: string) {
  const press = (action: "open" | "again", label: string): ReportButton[] => [
    { id: "rough", label: `${label}: ${title}`, intent: { do: "rough", id: rough, action } },
  ];
  const failed = state === "failed";
  const shows = page ? press("open", "Open it") : [];
  const one: ReportEntry = {
    ...{ id, number: kind === "sketch" ? "A rough version:" : "A measurement:", title },
    ...{ tag: when(at), what: null, advice: null, risk: null, todo: null, said: null, notes: [] },
    ...{ why: failed ? `It can't go on. ${says}` : says, proof: null },
    buttons: failed ? press("again", "Try again") : shows,
  };
  return one;
}

function groups(state: State, report: CatchUp): ReportGroup[] {
  const of = <T extends CatchUpTicket>(all: T[], id: string, more: (one: T) => Told) =>
    all.map((one, i) => entry(state, one, `${id}-${i}`, more(one)));
  const { merged, shipped, stuck, sent_back, working } = report;
  const all: ReportGroup[] = [
    {
      ...{ id: "waiting", label: "Waits for you" },
      entries: report.waiting.map((one, i) => waiting(state, one, `waiting-${i}`)),
    },
    missGroup(report, when),
    {
      ...{ id: "merged", label: "Merged by itself" },
      entries: of(merged, "merged", (one) => ({
        ...{ tag: mergedTag(one), why: one.why_merged ?? null, proof: proof(one) },
        notes: unasked(one),
      })),
    },
    {
      ...{ id: "shipped", label: "Merged by you" },
      entries: of(shipped, "shipped", ({ at }) => ({ tag: when(at) })),
    },
    {
      ...{ id: "ready", label: "Ready to try" },
      entries: of(report.ready, "ready", (one) => ready(state, one)),
    },
    { ...{ id: "stuck", label: "Got stuck" }, entries: of(stuck, "stuck", setback) },
    {
      ...{ id: "sent_back", label: "Sent back for fixes" },
      entries: of(sent_back, "sent_back", setback),
    },
    {
      ...{ id: "working", label: "Being worked on" },
      entries: of(working, "working", ({ model, doing }) => ({ tag: model, why: doing })),
    },
  ];
  all.push({
    ...{ id: "rough", label: "Made to settle a question" },
    entries: (report.rough ?? []).map((one, i) => made(one, `rough-${i}`)),
  });
  all.push(pstackGroup(state, report, when));
  return all.filter(({ id, entries }) => entries.length && (id === "waiting" || !report.empty));
}

/** Without news, one friendly line; what waits is under it. */
function quiet({ since, waiting: yours }: CatchUp): string {
  const nothing =
    since === null ? "Nothing has happened yet." : "Nothing new since you last looked.";
  return `${nothing} ${yours.length ? "This still waits for you." : "You're all caught up."}`;
}

function reportView(state: State, report: CatchUp): ReportView {
  const { id, since, made_at, empty, stale } = report;
  return {
    ...{ id, stale, summary: empty ? quiet(report) : report.summary },
    period: since === null ? `Up to ${when(made_at)}` : `From ${when(since)} to ${when(made_at)}`,
    ...{ groups: groups(state, report), spent: empty ? null : spent(report) },
  };
}

const LABEL = "What you missed";

export function reportPanelView(state: State): ReportPanelView {
  const { last, making, error } = state.report;
  const isNew = hasNews(state);
  return {
    ...{ isNew, label: isNew ? `${LABEL}, new report` : LABEL, error },
    waiting: making ? "Checking where everything stands. This can take half a minute." : null,
    report: last && !making ? reportView(state, last) : null,
  };
}
