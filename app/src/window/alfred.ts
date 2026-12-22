// Alfred's half of the window: the bar and his panel, over the engine's Alfred routes. The core
// (core.ts) asks it for its part of the View and hands it the intents it owns.
import type {
  AlfredCancel,
  AlfredFile,
  AlfredRevise,
  AlfredSend,
  AlfredState,
  TicketKey,
} from "../../../engine/src/api.ts";
import type { AlfredView, BarView, Intent } from "./view.ts";

/** What this part needs of `window.istack`. */
export interface AlfredBridge {
  alfred(): Promise<AlfredState>;
  alfredSend(send: AlfredSend): Promise<AlfredState>;
  alfredRevise(revise: AlfredRevise): Promise<AlfredState>;
  alfredFile(file: AlfredFile): Promise<AlfredState>;
  alfredCancel(cancel: AlfredCancel): Promise<AlfredState>;
  /** Starts the Mac's dictation in the focused field; false when it can't from here. */
  dictate(): Promise<boolean>;
}

export interface AlfredHost {
  bridge: AlfredBridge;
  /** Something of this part's changed: the core draws again. */
  changed(): void;
  /** Opens or closes Alfred's panel. */
  showPanel(open: boolean): void;
  /** Tickets were filed or changed: the core syncs, so they appear on their own. */
  filed(): void;
}

export interface AlfredPart {
  view(): { bar: BarView; alfred: AlfredView };
  /** Handles type, send, dictate, answer, file and cancelAlfred; false for any other intent. */
  handle(intent: Intent): boolean;
  /** The user pressed Send back on a stopped ticket: the bar now asks what to change in it. */
  revise(ticket: TicketKey, number: string): void;
  /** The core's poll: called every time it reads the board. */
  poll(): Promise<void>;
}

/** Placeholder until the real one is built: an idle Alfred whose bar only keeps its text. */
export function alfredPart(host: AlfredHost): AlfredPart {
  let text = "";
  return {
    view: () => ({
      bar: {
        ...{ text, placeholder: "Tell Alfred what you want", busy: false, canSend: false },
        dictate: { label: "Dictate", hint: null },
      },
      alfred: {
        ...{ phase: "idle", status: null, messages: [], choices: [], drafts: [], error: null },
        ...{ canFile: false, fileLabel: "File it", publicNote: null, canCancel: false },
      },
    }),
    handle(intent) {
      if (intent.do !== "type") return false;
      text = intent.text;
      host.changed();
      return true;
    },
    revise: () => host.showPanel(true),
    poll: async () => {},
  };
}
