// "What you missed" as the looks draw it: the engine's catch-up report (engine/src/api.ts, CatchUp)
// in the order to read it, in plain words. Pure.
import type {
  BoardTicket,
  CatchUp,
  CatchUpMerged,
  CatchUpStopped,
  CatchUpTicket,
  CatchUpWaiting,
  TicketState,
} from "../../../engine/src/api.ts";
import { plainProof } from "./core-names.ts";
import { idOf, type State } from "./core-state.ts";
import type {
  ReportButton,
  ReportEntry,
  ReportGroup,
  ReportPanelView,
  ReportProof,
  ReportView,
} from "./view.ts";

/** What to do about what waits, by what it waits for. */
const TODO: Record<CatchUpWaiting["for"], string> = {
  yes: "Say yes to it, or send it back.",
  stopped: "Look at why it stopped, then try again or say what to change.",
  check: "Check the pull request, then merge it on GitHub.",
  label: "Look at the test changes, then add the tests-approved label on GitHub.",
  resume: "Resume the automatic reviews.",
};

/** The state a ticket waits in, by what it waits for: with any other, it has moved on. */
const WAITS_IN: Record<CatchUpWaiting["for"], TicketState> = {
  ...{ yes: "awaiting_approval", stopped: "needs_user" },
  ...{ check: "in_review", label: "in_review", resume: "in_review" },
};

/** Where a ticket that waited has got to since the report. */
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

const when = (at: string): string =>
  new Date(at).toLocaleString("en-US", {
    ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  });

const usd = (dollars: number): string => `$${dollars.toFixed(2)}`;

function spent({ spent: { usd: spent, today_usd, daily_limit_usd } }: CatchUp): string {
  const limit = daily_limit_usd === null ? "" : `, of your ${usd(daily_limit_usd)} daily limit`;
  return `Spent: ${usd(spent)} in this time. Today so far: ${usd(today_usd)}${limit}.`;
}

const onBoard = (state: State, { number }: CatchUpTicket): BoardTicket | undefined =>
  state.board?.tickets.find((one) => one.number === number);

/** Its ticket, when the board has it, and its pages on GitHub. */
function buttons(state: State, one: CatchUpTicket): ReportButton[] {
  const { number, link, pr, pr_link } = one;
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
  return all;
}

type Told = Partial<Pick<ReportEntry, "tag" | "todo" | "why" | "notes" | "proof" | "buttons">>;

const entry = (state: State, one: CatchUpTicket, id: string, more: Told): ReportEntry => ({
  ...{ id, number: `#${one.number}`, title: one.title, tag: null, todo: null, why: null },
  ...{ notes: [], proof: null, buttons: buttons(state, one), ...more },
});

/** What waited when the report was made, as the board has it now: the report itself never changes. */
function waiting(state: State, one: CatchUpWaiting, id: string): ReportEntry {
  const { for: wants, not_merged, merging } = one;
  const now = onBoard(state, one)?.state;
  if (now && now !== WAITS_IN[wants]) return entry(state, one, id, { why: SINCE[now] });
  if (wants === "resume") return paused(state, one, id);
  // The engine's reason there is why it would go to that model, which its ticket tells.
  const why = wants === "yes" && !one.again ? "It is ready to start and needs your yes." : one.why;
  const notes = not_merged === null ? one.notes : [...one.notes, not_merged];
  const todo = one.again ? "Try again, or send it back." : TODO[wants];
  return entry(state, one, id, { todo: merging ? null : todo, why, notes });
}

/** A ticket whose review waits until the user resumes them. */
function paused(state: State, one: CatchUpWaiting, id: string): ReportEntry {
  if (state.board?.reviews.state !== "paused") {
    return entry(state, one, id, { why: "Its review waited while automatic reviews were paused." });
  }
  const resume: ReportButton = {
    ...{ id: "resume", label: `Resume reviews, for #${one.number}` },
    intent: { do: "resumeReviews" },
  };
  const all = [resume, ...buttons(state, one)];
  return entry(state, one, id, { todo: TODO.resume, why: one.why, buttons: all });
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

const ended = (state: State, all: CatchUpStopped[], what: string, id: string) =>
  all.map((one, i) =>
    entry(state, one, `${id}-${i}`, { tag: `${what} ${when(one.at)}`, why: one.why }),
  );

function groups(state: State, report: CatchUp): ReportGroup[] {
  const of = <T extends CatchUpTicket>(all: T[], id: string, more: (one: T) => Told) =>
    all.map((one, i) => entry(state, one, `${id}-${i}`, more(one)));
  const { merged, shipped, stopped, failed, working } = report;
  const all: ReportGroup[] = [
    {
      ...{ id: "waiting", label: "Waits for you" },
      entries: report.waiting.map((one, i) => waiting(state, one, `waiting-${i}`)),
    },
    {
      ...{ id: "merged", label: "Merged by itself" },
      entries: of(merged, "merged", (one) => ({ tag: mergedTag(one), proof: proof(one) })),
    },
    {
      ...{ id: "shipped", label: "Merged by you" },
      entries: of(shipped, "shipped", ({ at }) => ({ tag: when(at) })),
    },
    {
      ...{ id: "stopped", label: "Stopped or failed" },
      entries: [
        ...ended(state, stopped, "Stopped", "stopped"),
        ...ended(state, failed, "Run failed", "failed"),
      ],
    },
    {
      ...{ id: "working", label: "Being worked on" },
      entries: of(working, "working", ({ model, doing }) => ({ tag: model, why: doing })),
    },
  ];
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
