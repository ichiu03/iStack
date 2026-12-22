// "What you missed" as the looks draw it: the engine's catch-up report (engine/src/api.ts, CatchUp)
// in the order to read it, in plain words. Pure.
import type {
  CatchUp,
  CatchUpMerged,
  CatchUpStopped,
  CatchUpTicket,
  CatchUpWaiting,
} from "../../../engine/src/api.ts";
import { idOf, type State } from "./core-state.ts";
import type {
  ReportButton,
  ReportEntry,
  ReportGroup,
  ReportPanelView,
  ReportProof,
  ReportView,
} from "./view.ts";

/** What to do about what waits, by what it waits for; `resume` while reviews are still paused. */
const TODO: Record<CatchUpWaiting["for"], string> = {
  yes: "Say yes to it, or send it back.",
  stopped: "Look at why it stopped, then try again or say what to change.",
  check: "Check the pull request, then merge it on GitHub.",
  label: "Look at the test changes, then add the tests-approved label on GitHub.",
  resume: "Resume the automatic reviews.",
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

/** Its ticket, when the board has it, and its pages on GitHub. */
function buttons(state: State, { number, link, pr, pr_link }: CatchUpTicket): ReportButton[] {
  const ticket = state.board?.tickets.find((one) => one.number === number);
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

function waiting(state: State, one: CatchUpWaiting, id: string): ReportEntry {
  const { for: wants, why, not_merged } = one;
  const notes = not_merged === null ? one.notes : [...one.notes, not_merged];
  if (wants !== "resume") return entry(state, one, id, { todo: TODO[wants], why, notes });
  if (state.board?.reviews.state !== "paused") {
    return entry(state, one, id, { why: "Its review waited while automatic reviews were paused." });
  }
  const resume: ReportButton = {
    ...{ id: "resume", label: `Resume reviews, for #${one.number}` },
    intent: { do: "resumeReviews" },
  };
  const all = [resume, ...buttons(state, one)];
  return entry(state, one, id, { todo: TODO.resume, why, notes, buttons: all });
}

function proof({ done, review, notes }: CatchUpMerged): ReportProof {
  return {
    done: done.map(({ id, text, status, why, proof: found }) => {
      const names = found.map((one) => one.name).join(", ");
      const proved = status === "proven";
      const by = names ? `Proved by ${names}` : "Proved";
      return { id, text, proved, proof: proved ? by : `Not proven: ${why}` };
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
