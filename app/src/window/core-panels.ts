// The results and settings panels' part of the View.
import type {
  AutoMergeSetting,
  CloudSetting,
  Effort,
  Look,
  ReportWindow,
  ResultNumbers,
  VoiceSetting,
} from "../../../engine/src/api.ts";
import type { State } from "./core-state.ts";
import { namesView } from "./core-tags.ts";
import type { Figure, Option, ResultsView, SettingsView } from "./view.ts";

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
  return { window, windows, figures, empty: null };
}

const MINUTE = 60_000;

/** "just now", "2 minutes ago", "3 hours ago". */
function ago(ms: number): string {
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
const mergeHint = ({ auto_merge, held }: AutoMergeSetting): string =>
  auto_merge === "on" ? (held ?? MERGES) : "You merge each pull request";

/** Where tickets run. That GitHub has to be ready for it is said here; that it wasn't, on the ticket. */
const cloudHint = ({ cloud, at_once }: CloudSetting): string =>
  cloud === "on"
    ? `Up to ${at_once} tickets at once on GitHub's machines. Those that need the Mac run here, and so does one that GitHub won't run`
    : "Every ticket runs on this Mac";

function toggles({
  voice,
  autoMerge,
  cloud,
  agents,
  saving,
  board,
}: State): SettingsView["toggles"] {
  const connected = new Set(board?.choices.map((choice) => choice.agent));
  const hint = (name: string, on: boolean) => {
    if (!on) return "Off: gets no work";
    return !board || connected.has(name) ? "Takes work" : "Not connected yet";
  };
  return [
    {
      ...{ id: "voice", label: "Voice mode", hint: voice && VOICE[voice] },
      ...{ on: voice === "on", disabled: saving || voice === null },
    },
    {
      ...{ id: "auto_merge", label: "Merge by itself", hint: autoMerge && mergeHint(autoMerge) },
      ...{ on: autoMerge?.auto_merge === "on", disabled: saving || autoMerge === null },
    },
    ...(cloud
      ? [
          {
            ...{ id: "cloud", label: "Run in the cloud", hint: cloudHint(cloud) },
            ...{ on: cloud.cloud === "on", disabled: saving },
          },
        ]
      : []),
    ...agents.map(({ name, label, enabled }) => ({
      ...{ id: name, label, hint: hint(name, enabled), on: enabled, disabled: saving },
    })),
  ];
}

export const settingsView = (state: State, now: number): SettingsView => ({
  looks: options(LOOKS, state.look),
  toggles: toggles(state),
  names: namesView(state),
  synced: synced(state, now),
  syncing: state.sync.running,
  error: state.settingsError,
});
