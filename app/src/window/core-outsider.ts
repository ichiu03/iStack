// The outside reviewer in the settings: whose own review on GitHub a pull request waits for before iStack
// merges it. The engine asks GitHub whether that login can be one (engine/src/review/outside-login.ts).
import type { OutsideSetting } from "../../../engine/src/api.ts";
import { byTestId } from "./core-focus.ts";
import type { State } from "./core-state.ts";
import { type Handlers, IDS, type OutsiderView } from "./view.ts";

const NOBODY =
  "Nobody. Name a login on GitHub, such as coderabbitai[bot], and a pull request also waits for its approval before iStack merges it.";

/** What the known ones need, by their own docs (docs/architecture.md, "An outside reviewer"). */
const NEEDS: Record<string, string> = {
  "coderabbitai[bot]":
    "Switch its automatic approvals on (reviews.auto_approvals in .coderabbit.yaml): without them it never approves, so each pull request it finds nothing in comes to you.",
  "greptile-apps[bot]":
    "Switch its approvals on (autoApprove in greptile.json): without them it never approves, so each pull request it finds nothing in comes to you.",
  "chatgpt-codex-connector[bot]":
    "It never approves, so each pull request it finds nothing in comes to you.",
};

function hint(login: string): string {
  if (!login) return NOBODY;
  const waits = `A pull request waits for ${login} to approve its newest commit before iStack merges it. After 2 hours without a review, or once it leaves only words, it comes to you.`;
  return [waits, NEEDS[login.toLowerCase()]].filter(Boolean).join(" ");
}

/** Null until the board has said who it is. */
export function outsiderView(state: State): OutsiderView | null {
  const { board, outsiderText, outsiderError: error, saving } = state;
  if (!board?.outside) return null;
  const { login } = board.outside;
  const text = outsiderText ?? login;
  return { text, hint: hint(login), canSave: !saving && text.trim() !== login, error };
}

export interface OutsiderDeps {
  state: State;
  changed(): void;
  focus(selector: string): void;
  /** Saves it unless something else is being saved, then keeps what the engine saved. */
  save(login: string, keep: (saved: OutsideSetting) => void): Promise<void>;
}

/** What the field's intents do. */
export function outsiderPart({ state, changed, focus, save }: OutsiderDeps) {
  return {
    typeOutsider: ({ text }) => {
      Object.assign(state, { outsiderText: text, outsiderError: null });
      changed();
    },
    saveOutsider: () => {
      const view = outsiderView(state);
      if (!view?.canSave) return;
      return save(view.text, (saved) => {
        if (state.board) state.board = { ...state.board, outside: saved };
        // What was typed since stays.
        if (state.outsiderText === view.text) state.outsiderText = null;
        focus(byTestId(IDS.outsiderInput));
      });
    },
  } satisfies Handlers;
}
