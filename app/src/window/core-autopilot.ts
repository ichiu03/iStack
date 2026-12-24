// Autopilot in the window: what turning it on would do, said before the press that does; while it is on,
// for which tickets and how to stop it. The engine decides and keeps all of it (conductor/autopilot.ts);
// each read of the board, a second apart, is what shows. See docs/architecture.md, "Autopilot".
import type { AutopilotTicket, AutopilotView } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { type State, whyNot } from "./core-state.ts";
import type { AutopilotAction, AutopilotPill, AutopilotSettings, Handlers, View } from "./view.ts";

/** How long an offer that just changed takes no yes: a press then was meant for the one before. */
const UNREAD_MS = 1_000;
/** The most tickets named in the header; the settings name them all. */
const MOST_NAMED = 3;

const WHAT =
  "For the tickets you have approved by then, iStack merges what passed every check and review without asking you. Approve a ticket first.";
const BED =
  "“I'm going to bed” also keeps this Mac awake until the work ends. Closing its lid still puts it to sleep.";

const button = (action: AutopilotAction, label: string, main = false) => ({ action, label, main });
const OFF = button("off", "Turn autopilot off", true);
const TO_BED = button("bed", "I'm going to bed");

const time = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "#7, #8, #9 and 4 more". */
function named(numbers: number[]): string {
  const more = numbers.length - MOST_NAMED;
  const first = numbers.slice(0, more > 0 ? MOST_NAMED : undefined).map((number) => `#${number}`);
  const last = more > 0 ? `${more} more` : first.pop();
  return first.length ? `${first.join(", ")} and ${last}` : `${last}`;
}

const covered = (view: AutopilotView | undefined) =>
  view?.on?.tickets.filter((one) => one.over === null) ?? [];

/** Whether autopilot covers a ticket of the board's now. */
export const onAutopilot = ({ board }: State, number: number): boolean =>
  covered(board?.autopilot).some((one) => one.number === number);

const row = ({ number, title, waits }: AutopilotTicket, over: string | null) => {
  const then = waits === null ? "Merges once it has passed" : `Waits for you to merge: ${waits}`;
  return { id: `#${number}`, title, text: over ?? then };
};

/** What the settings say while it is on. */
function whileOn({ on, offer, held }: AutopilotView): Omit<AutopilotSettings, "error" | "busy"> {
  if (!on) return whileOff({ on, offer, held });
  const said = on.words === null ? "" : ` You said: “${on.words}”`;
  const toBed = !on.bed && offer !== null;
  return {
    ...{ on: true, says: on.says, tickets: on.tickets.map((one) => row(one, one.over)) },
    notes: [
      `On since ${time(on.at)}. It ends when these are finished, or when you turn it off.${said}`,
      ...(on.mac === null ? [] : [on.mac]),
      ...(held === null ? [] : [held]),
      ...(toBed ? [`If you go to bed now: ${offer.says} ${BED}`] : []),
    ],
    buttons: toBed ? [OFF, TO_BED] : [OFF],
  };
}

function whileOff({ offer, held }: AutopilotView): Omit<AutopilotSettings, "error" | "busy"> {
  const notes = held === null ? [] : [held];
  if (!offer) return { on: false, says: WHAT, tickets: [], notes, buttons: [] };
  return {
    ...{ on: false, says: offer.says, tickets: offer.tickets.map((one) => row(one, null)) },
    ...{ notes: [BED, ...notes], buttons: [button("on", "Turn autopilot on", true), TO_BED] },
  };
}

export interface AutopilotDeps {
  bridge: Pick<IstackBridge, "autopilotOn" | "autopilotOff">;
  state: State;
  changed(): void;
  /** Reads the board again. */
  refresh(): Promise<unknown>;
  now?(): number;
}

export function autopilotPart(deps: AutopilotDeps) {
  const { bridge, state, changed, refresh, now = Date.now } = deps;
  let busy = false;
  let error: string | null = null;
  /** Whether the board last had it on, and when it went off, whoever ended it: "Turn off" went then. */
  let wasOn = false;
  let stopped = Number.NEGATIVE_INFINITY;
  /** The offer the board last had, and when it became another. */
  let offered: { version: string | undefined; at: number } = { version: undefined, at: 0 };

  /** Notes what the board that was just read offers, and whether autopilot went off since the last. */
  function took(): void {
    const { on, offer } = state.board?.autopilot ?? {};
    if (offer?.version !== offered.version) offered = { version: offer?.version, at: now() };
    if (wasOn && on === null) stopped = now();
    if (on !== undefined) wasOn = on !== null;
  }

  /** The line in the header; none while it is off. */
  function pill(): AutopilotPill | null {
    const view = state.board?.autopilot;
    if (!view?.on) return null;
    const left = covered(view).map((one) => one.number);
    const text = left.length ? `Autopilot is on for ${named(left)}` : "Autopilot is ending";
    return { text, says: view.on.says, busy };
  }

  /** The part in the settings; null until the board has been read. */
  function settings(): AutopilotSettings | null {
    const view = state.board?.autopilot;
    return view ? { ...whileOn(view), busy, error } : null;
  }

  function failed(why: string): void {
    // Where the user is: the settings say it beside the button, elsewhere it is the one notice.
    if (state.panel === "settings") error = why;
    else state.failed = why;
  }

  /** Why a press that turns it on may have been meant for what was there a moment ago; else null. */
  function tooSoon(): string | null {
    if (now() - stopped < UNREAD_MS) return "Autopilot just went off. Press again to turn it on.";
    const changes = now() - offered.at < UNREAD_MS;
    return changes ? "The tickets just changed. Read it, then press again." : null;
  }

  const turnOn = (version: string, bed: boolean) =>
    bridge
      .autopilotOn({ version, bed })
      .catch((why) => failed(`Couldn't turn autopilot on: ${whyNot(why)}`));

  /** What still goes on is told in the one notice, as neither the header nor the settings have it then. */
  const turnOff = () =>
    bridge.autopilotOff().then(
      ({ still }) => {
        if (still) state.told = `Autopilot is off. ${still}`;
      },
      (why) => failed(`Couldn't turn autopilot off: ${whyNot(why)}`),
    );

  /** Asks the engine, with the buttons off until the board shows what came of it. */
  async function during(work: () => Promise<unknown>): Promise<void> {
    busy = true;
    state.told = null;
    changed();
    await work();
    await refresh();
    busy = false;
    changed();
  }

  async function press(action: AutopilotAction): Promise<void> {
    if (busy) return;
    error = null;
    if (action === "off") return during(turnOff);
    const { version } = offered;
    if (version === undefined) return;
    error = tooSoon();
    if (error !== null) return changed();
    await during(() => turnOn(version, action === "bed"));
  }

  const handlers = { autopilot: ({ action }) => press(action) } satisfies Handlers;
  const show = (view: View): View => ({
    ...view,
    ...{ autopilot: pill(), settings: { ...view.settings, autopilot: settings() } },
  });
  return { took, show, handlers };
}

export type AutopilotPart = ReturnType<typeof autopilotPart>;
