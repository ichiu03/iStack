import type {
  AgentSwitches,
  Effort,
  EffortSetting,
  LedgerReport,
  ReportWindow,
  Settings,
} from "../../engine/src/api.ts";
import { loadApprovals } from "./approvals.ts";
import type { IstackBridge } from "./bridge.ts";
import type { EngineConnection, LedgerView } from "./engine-client.ts";
import "./nav.ts";

type ConnectionSource = EngineConnection["source"];

declare global {
  interface Window {
    istack: IstackBridge;
  }
}

const HOW: Record<ConnectionSource, string> = {
  started: "started it",
  existing: "already running",
  replaced: "replaced an outdated engine",
};

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = byId("status");
const voice = byId<HTMLInputElement>("voice");
const voiceHint = byId("voice-hint");
const agents = byId<HTMLFieldSetElement>("agents");
const agentsLegend = agents.querySelector("legend") as HTMLLegendElement;
const agentsHint = byId("agents-hint");
const effort = byId<HTMLFieldSetElement>("effort");
const effortHint = byId("effort-hint");
const ledgerWindow = byId<HTMLFieldSetElement>("ledger-window");
const report = byId("ledger-report");

const message = (error: unknown) => (error as Error).message;

/** Loads a control's saved state; a failure shows in its hint and leaves it disabled. */
async function load<T>(hint: HTMLElement, request: () => Promise<T>, show: (saved: T) => void) {
  try {
    show(await request());
  } catch (error) {
    hint.textContent = `Couldn't load: ${message(error)}`;
  }
}

/** Saves through the engine, then shows what it saved; on failure undoes the click and says why. */
async function save<T>(
  control: HTMLInputElement | HTMLFieldSetElement,
  hint: HTMLElement,
  request: () => Promise<T>,
  show: (saved: T) => void,
  undo: () => void,
) {
  control.disabled = true;
  try {
    hint.textContent = "";
    show(await request());
  } catch (error) {
    undo();
    hint.textContent = `Couldn't save: ${message(error)}`;
  }
  control.disabled = false;
}

// Always show what the engine saved, never what we hoped to save.
function showVoice(settings: Settings): void {
  voice.checked = settings.voice === "on";
  voice.disabled = false;
  voiceHint.textContent = settings.voice === "unset" ? "Not set yet: Alfred will ask." : "";
}

/** One agent's card: its name and switch (the label names the checkbox), and whether it takes work. */
function agentSwitch({ name, enabled }: AgentSwitches["agents"][number]): HTMLDivElement {
  const card = Object.assign(document.createElement("div"), { className: "set" });
  const label = Object.assign(document.createElement("label"), { className: "set-top" });
  const track = Object.assign(document.createElement("span"), { className: "sw" });
  const input = Object.assign(document.createElement("input"), {
    type: "checkbox",
    checked: enabled,
  });
  const knob = document.createElement("i");
  const note = document.createElement("small");
  input.dataset.agent = name;
  knob.setAttribute("aria-hidden", "true");
  note.textContent = enabled ? "Takes work" : "Off for now";
  track.append(input, knob);
  label.append(Object.assign(document.createElement("span"), { textContent: name }), track);
  card.append(label, note);
  return card;
}

function showAgents(saved: AgentSwitches): void {
  agents.replaceChildren(agentsLegend, ...saved.agents.map(agentSwitch));
  agents.disabled = false;
}

let savedEffort: Effort;

function showEffort(saved: EffortSetting): void {
  savedEffort = saved.effort;
  for (const radio of effort.querySelectorAll("input"))
    radio.checked = radio.value === saved.effort;
  effort.disabled = false;
}

function cell(tag: keyof HTMLElementTagNameMap, text: string, className = ""): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

/** The report as `pnpm ledger report` prints it: heading, notes, then one table per section. */
function reportView({ heading, notes, columns, sections }: LedgerReport): HTMLElement[] {
  const title = cell("p", heading);
  title.dataset.testid = "ledger-heading";
  const tables = sections.map((section) => {
    const table = document.createElement("table");
    table.createCaption().textContent = section.title;
    table
      .createTHead()
      .insertRow()
      .append(...columns.map((column) => cell("th", column)));
    const body = table.createTBody();
    for (const row of section.rows) body.insertRow().append(...row.map((text) => cell("td", text)));
    return table;
  });
  const overall = sections[0]?.rows[0];
  const figures = overall ? [kpis(columns, overall)] : [];
  return [title, ...notes.map((note) => cell("p", note, "hint")), ...figures, ...tables];
}

/** The Overall row as tiles, dollars in the accent; a bracketed figure shows as previous. */
function kpis(columns: string[], overall: string[]): HTMLElement {
  const tiles = columns.slice(1).map((column, i) => {
    const [, now, before] = /^(.*) \((.*)\)$/.exec(overall[i + 1] ?? "") ?? ["", overall[i + 1]];
    const tile = cell("div", "", column === "dollars" ? "kpi lead" : "kpi");
    tile.append(cell("b", now ?? "", "kpi-value"), cell("span", column, "kpi-label"));
    if (before !== undefined) tile.append(cell("span", `previous ${before}`, "kpi-before"));
    return tile;
  });
  const strip = cell("div", "", "kpis");
  strip.append(...tiles);
  return strip;
}

function ledgerState(view: LedgerView): [string, HTMLElement[] | string] {
  if (!view.ok) return ["error", `Couldn't read the ledger: ${view.error}`];
  if (view.report.attempts === 0) return ["empty", "No attempts recorded yet"];
  return ["filled", reportView(view.report)];
}

let ledgerRequest = 0;

async function showLedger(): Promise<void> {
  const chosen = ledgerWindow.querySelector("input:checked") as HTMLInputElement;
  const shown = chosen.value as ReportWindow;
  const request = ++ledgerRequest;
  let view: LedgerView;
  try {
    view = await window.istack.ledgerReport(shown);
  } catch (error) {
    view = { ok: false, error: message(error) };
  }
  if (request !== ledgerRequest) return; // a later choice is on its way
  const [state, content] = ledgerState(view);
  if (typeof content === "string") report.textContent = content;
  else report.replaceChildren(...content);
  Object.assign(report.dataset, { state, window: shown });
}

async function connect(): Promise<void> {
  const state = await window.istack.connection();
  if (!state.ok) {
    status.dataset.state = "error";
    status.textContent = `Not connected: ${state.error}`;
    return;
  }
  Object.assign(status.dataset, { state: "connected", source: state.source, pid: state.pid });
  status.textContent = `Connected to the engine at ${state.url} (${HOW[state.source]}, pid ${state.pid})`;
  await Promise.all([
    load(voiceHint, window.istack.getSettings, showVoice),
    load(agentsHint, window.istack.getAgents, showAgents),
    load(effortHint, window.istack.getEffort, showEffort),
    showLedger(),
    loadApprovals(),
  ]);
}

voice.addEventListener("change", () =>
  save(
    voice,
    voiceHint,
    () => window.istack.setVoice(voice.checked ? "on" : "off"),
    showVoice,
    () => {
      voice.checked = !voice.checked;
    },
  ),
);

agents.addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  const name = input.dataset.agent as string;
  save(
    agents,
    agentsHint,
    () => window.istack.setAgent(name, input.checked),
    showAgents,
    () => {
      input.checked = !input.checked;
    },
  );
});

effort.addEventListener("change", (event) => {
  const chosen = (event.target as HTMLInputElement).value as Effort;
  save(
    effort,
    effortHint,
    () => window.istack.setEffort(chosen),
    showEffort,
    () => showEffort({ effort: savedEffort }),
  );
});

ledgerWindow.addEventListener("change", showLedger);

connect();
