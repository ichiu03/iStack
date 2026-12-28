// The results and settings panels' part of the View.
import type {
  Approvals,
  ApprovedWrong,
  AutoMergeSetting,
  CloudSetting,
  CostKind,
  DailyLimitSetting,
  Effort,
  Look,
  ReportWindow,
  ResultNumbers,
  Role,
  VoiceSetting,
} from "../../../engine/src/api.ts";
import { checksOffWords } from "./core-checks.ts";
import { leftoversView } from "./core-leftovers.ts";
import { dollars, limitView } from "./core-limit.ts";
import { outsiderView } from "./core-outsider.ts";
import { plantedToggle } from "./core-planted.ts";
import type { State } from "./core-state.ts";
import { namesView } from "./core-tags.ts";
import type { Figure, ModelsView, Option, ResultsView, SettingsView } from "./view.ts";

// api.ts's LOOKS, EFFORTS and REPORT_WINDOWS, restated: the sandboxed window can't load api.ts,
// which needs Node. As records, so one that is missing or unknown doesn't compile.
const LOOKS: Record<Look, string> = { arcade: "Arcade", kitchen: "Kitchen", midnight: "Midnight" };
const EFFORTS: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High" };
const WINDOWS: Record<ReportWindow, string> = { "7d": "7 days", "30d": "30 days", all: "All time" };

export const options = (labels: Record<string, string>, on: string | null | undefined): Option[] =>
  Object.entries(labels).map(([id, label]) => ({ id, label, on: id === on }));

export const effortOptions = (on: Effort | null | undefined) => options(EFFORTS, on);

type Say = (numbers: ResultNumbers) => string | null;

const cost: Say = ({ usd_per_shipped: usd }) => (usd === null ? null : `$${usd.toFixed(2)}`);
const undone: Say = ({ merged, undone: n }) => (merged ? `${n} of ${merged}` : null);
const minutes: Say = ({ review_minutes: spent }) =>
  typeof spent === "number" ? `${spent.toFixed(1)} min` : null;

/** Each figure: its label, how its number is said, and what stands in when there is none. */
const FIGURES: [Figure["id"], string, Say, string][] = [
  ["shipped", "Shipped", ({ shipped }) => String(shipped), "0"],
  ["cost", "Cost per shipped ticket", cost, "None shipped yet"],
  ["undone", "Undone after shipping", undone, "None shipped yet"],
  ["review", "Your review time per ticket", minutes, "Not tracked yet"],
];

/** "#38 (fixed by #52)" */
const wrongly = ({ number, how, by }: ApprovedWrong) =>
  `#${number} (${how}${by === null ? "" : ` by #${by}`})`;

const looked = ({ approved, looked: timed, minutes: mean }: Approvals): string => {
  if (mean === null) return "How long you look before your yes hasn't been timed yet.";
  const some = timed < approved ? `, timed for ${timed} of ${approved}` : "";
  return `You looked for ${mean.toFixed(1)} min on average before your yes${some}.`;
};

const wentWrong = ({ approved, wrong }: Approvals): string => {
  const which = `later fixed or undone${wrong.length ? `: ${wrong.map(wrongly).join(", ")}` : ""}.`;
  if (approved === 1) return `The 1 change you approved was ${wrong.length ? "" : "not "}${which}`;
  const some = `${wrong.length || "None"} of the ${approved} changes you approved`;
  return `${some} ${wrong.length > 1 ? "were" : "was"} ${which}`;
};

/** Both numbers on the user's own yes, in one line. */
const approvalsLine = (all: Approvals): string =>
  [
    ...[looked(all), wentWrong(all)],
    ...(all.no_history ? ["iStack couldn't read the code's history, so there may be more."] : []),
  ].join(" ");

export function resultsView({ results }: State): ResultsView {
  const { window, read, error } = results;
  const windows = options(WINDOWS, window);
  if (error) return { window, windows, figures: null, empty: `Couldn't read them: ${error}` };
  if (!read) return { window, windows, figures: null, empty: null };
  const { current, previous } = read;
  if (!current.attempts && !previous?.attempts) {
    const when = window === "all" ? "yet" : `in the last ${WINDOWS[window]}`;
    return { window, windows, figures: null, empty: `Nothing recorded ${when}.` };
  }
  const figures = FIGURES.map(([id, label, say, none]): Figure => {
    const was = previous?.attempts ? say(previous) : null;
    const compared = was && `was ${was} the ${WINDOWS[window]} before`;
    return { id, label, value: say(current) ?? none, compared };
  });
  // Both numbers on the user's yes stand in for the ledger's bare minutes, once there was one.
  if (!read.approvals) return { window, windows, figures, empty: null };
  const others = figures.filter(({ id }) => id !== "review");
  const line = approvalsLine(read.approvals);
  return { window, windows, figures: others, approvals: line, empty: null };
}

const MINUTE = 60_000;

/** "just now", "2 minutes ago", "3 hours ago". */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return "just now";
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : [Math.floor(minutes / 60), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

function synced({ sync }: State, now: number): string {
  if (sync.running) return "Checking GitHub…";
  if (sync.error) return `Couldn't check GitHub: ${sync.error}`;
  return sync.at === null ? "Not checked yet" : `Checked GitHub ${ago(now - sync.at)}`;
}

const BUTTONS = "Off: Alfred offers buttons to answer with";
/** How Alfred asks; the engine takes a voice mode never set as off. */
const VOICE: Record<VoiceSetting, string> = {
  ...{ on: "On: Alfred asks in plain text, for listening", off: BUTTONS, unset: BUTTONS },
};

const MERGES =
  "Merges what passed every check and the review. High-risk tickets, and ones that need the tests-approved label, still wait for you";

/** Who merges; while the engine merges nothing though it may, why. */
const mergeHint = (
  { auto_merge, held }: AutoMergeSetting,
  state: State,
  autopilot: boolean,
): string => {
  if (auto_merge === "on") return held ?? checksOffWords(state) ?? MERGES;
  return `You merge each pull request${autopilot ? ", but for those autopilot is on for" : ""}`;
};

/** Where tickets run. That GitHub has to be ready for it is said here; that it wasn't, on the ticket. */
const cloudHint = ({ cloud, limit: { minutes, usd }, why }: CloudSetting): string => {
  if (why !== undefined) return start(why);
  const where =
    cloud === "on"
      ? "Tickets run on GitHub's machines. Those that need the Mac run here, and so does one that GitHub won't run"
      : "Every ticket runs on this Mac";
  return `${where}. A run in the cloud ends at ${minutes} minutes or ${dollars(usd)} at the latest, and works by the pstack that iStack ships, not a newer one`;
};

const COSTS: Record<CostKind, string> = {
  plan: "Claude plan usage at API prices, not a charge",
  charge: "These are real charges",
  mixed: "Part Claude plan usage at API prices, part real charges",
  unknown: "iStack can't tell whether this is plan usage or real charges",
};

/** The limit's amount, what today has spent, and what those dollars are. */
function limitHint({ daily_limit, limit_usd, today_usd, cost }: DailyLimitSetting) {
  const limit = dollars(limit_usd);
  const spent = dollars(today_usd);
  const today =
    daily_limit === "on"
      ? `${spent} of ${limit} spent today`
      : `Off: nothing waits at ${limit}. ${spent} spent today`;
  return `${today}. ${COSTS[cost]}`;
}

function toggles(state: State): SettingsView["toggles"] {
  const { voice, autoMerge, cloud, agents, saving, board } = state;
  const connected = new Set(board?.choices.map((choice) => choice.agent));
  const hint = (name: string, on: boolean) => {
    if (!on) return "Off: gets no work";
    return !board || connected.has(name) ? "Takes work" : "Not connected yet";
  };
  const limit = board?.daily_limit;
  return [
    {
      ...{ id: "voice", label: "Voice mode", hint: voice && VOICE[voice] },
      ...{ on: voice === "on", disabled: saving || voice === null },
    },
    {
      ...{
        id: "auto_merge",
        label: "Merge by itself",
        hint: autoMerge && mergeHint(autoMerge, state, !!board?.autopilot?.on),
      },
      ...{ on: autoMerge?.auto_merge === "on", disabled: saving || autoMerge === null },
    },
    {
      ...{ id: "daily_limit", label: "Daily money limit", hint: limit ? limitHint(limit) : null },
      ...{ on: limit?.daily_limit !== "off", disabled: saving || !limit },
    },
    ...plantedToggle(state),
    ...(cloud
      ? [
          {
            ...{ id: "cloud", label: "Run in the cloud", hint: cloudHint(cloud) },
            ...{ on: cloud.cloud === "on", disabled: saving || cloud.why !== undefined },
          },
        ]
      : []),
    ...agents.map(({ name, label, enabled }) => ({
      ...{ id: name, label, hint: hint(name, enabled), on: enabled, disabled: saving },
    })),
  ];
}

/** Each role in the user's words, and what it covers. */
const ROLES: Record<Role, [string, string]> = {
  builder: ["Building", "Tickets, their next tries and their fixes, with any helpers"],
  checker: [
    "The final check",
    "All who check a finished change or a new pstack, and the tests of that check",
  ],
  alfred: ["Alfred", "His questions and the tickets he writes with you"],
  drafts: ["Drafts from agents’ notes", "Tickets he writes from problems your agents report"],
  rough: ["Rough versions", "The quick sketches and measurements he shows you"],
};

const start = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/** The model a role runs on is among them even when it may no longer be picked. */
function modelsView({ roles: setting, saving }: State): ModelsView | null {
  if (!setting) return null;
  const { usual, roles, models } = setting;
  const names = Object.fromEntries(models.map(({ id, name }) => [id, name]));
  const effort = EFFORTS[usual.effort].toLowerCase();
  return {
    hint: `${names[usual.model] ?? usual.model}, ${effort} effort, unless you change it here. A change holds from the next run`,
    rows: roles.map(({ role, model, effort, not_usual }) => {
      const [label, hint] = ROLES[role];
      return {
        ...{ id: role, label, hint, note: not_usual ? start(not_usual) : null },
        models: options(model in names ? names : { [model]: model, ...names }, model),
        ...{ efforts: effortOptions(effort), disabled: saving },
      };
    }),
  };
}

export const settingsView = (state: State, now: number): SettingsView => ({
  looks: options(LOOKS, state.look),
  toggles: toggles(state),
  models: modelsView(state),
  names: namesView(state),
  limit: limitView(state),
  outsider: outsiderView(state),
  leftovers: leftoversView(state),
  synced: synced(state, now),
  syncing: state.sync.running,
  error: state.settingsError,
});
