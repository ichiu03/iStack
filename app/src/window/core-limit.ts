// The daily limit for today alone, in the settings beside the limit's switch. It counts at once, and from
// tomorrow the usual one does again. The engine says which amounts will do (limitIn, engine/src/settings.ts).
import type { DailyLimitSetting } from "../../../engine/src/api.ts";
import { byTestId } from "./core-focus.ts";
import type { State } from "./core-state.ts";
import { type Handlers, IDS, type LimitView } from "./view.ts";

export const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** What counts today, whatever is in the box (`isTyped`: not that), and what does from tomorrow. */
function hint(limit: DailyLimitSetting, isTyped: boolean): string {
  const { daily_limit, limit_usd, usual_usd, today_usd } = limit;
  const isUsual = usual_usd === undefined;
  return [
    `Today it is ${dollars(limit_usd)}${isUsual ? ", as usual" : ""}.`,
    ...(daily_limit === "on" && today_usd >= limit_usd ? ["It is reached, so work waits."] : []),
    ...(isTyped ? ["The amount in the box isn't saved yet."] : []),
    isUsual
      ? "Another amount counts for today only."
      : `From tomorrow it is ${dollars(usual_usd)} again.`,
  ].join(" ");
}

/** Null until the board has said what it is. */
export function limitView({ board, limitText, limitError, saving }: State): LimitView | null {
  const limit = board?.daily_limit;
  if (!limit) return null;
  const now = String(limit.limit_usd);
  const text = limitText ?? now;
  const isTyped = text.trim() !== now;
  return {
    ...{ text, hint: hint(limit, isTyped), canSave: !saving && isTyped, error: limitError },
    back: limit.usual_usd === undefined ? null : `Back to ${dollars(limit.usual_usd)}`,
    busy: saving,
  };
}

export interface LimitDeps {
  state: State;
  changed(): void;
  /** As Focus has it. */
  later(): (selector: string) => void;
  /** Saves it unless something else is being saved, and calls `keep` once the engine has. */
  save(today: string | null, keep: () => void): Promise<void>;
}

/** What the field's intents do. */
export function limitPart({ state, changed, later, save }: LimitDeps) {
  async function put(today: string | null): Promise<void> {
    const typed = state.limitText;
    const to = later();
    await save(today, () => {
      // What was typed since stays.
      if (state.limitText === typed) state.limitText = null;
      to(byTestId(IDS.limitInput)); // the button that was pressed is gone, or off
    });
  }
  return {
    typeLimit: ({ text }) => {
      Object.assign(state, { limitText: text, limitError: null });
      changed();
    },
    saveLimit: () => {
      const view = limitView(state);
      if (view?.canSave) return put(view.text);
    },
    usualLimit: () => put(null),
  } satisfies Handlers;
}
