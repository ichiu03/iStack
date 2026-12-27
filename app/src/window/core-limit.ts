// The daily limit for today alone, in the settings beside the limit's switch. It counts at once, and from
// tomorrow the usual one does again. The engine says which amounts will do (limitIn, engine/src/settings.ts).
import type { DailyLimitSetting } from "../../../engine/src/api.ts";
import { byTestId } from "./core-focus.ts";
import type { State } from "./core-state.ts";
import { type Handlers, IDS, type LimitView } from "./view.ts";

export const dollars = (usd: number) => `$${usd.toFixed(2)}`;

function hint({ daily_limit, limit_usd, usual_usd, today_usd }: DailyLimitSetting): string {
  const isReached = daily_limit === "on" && today_usd >= limit_usd;
  const now = [
    ...(usual_usd === undefined ? [] : [`Today it is ${dollars(limit_usd)}.`]),
    ...(isReached ? ["It is reached, so work waits."] : []),
    ...(usual_usd === undefined ? ["Another amount counts for today only."] : []),
  ];
  return `${now.join(" ")} From tomorrow it is ${dollars(usual_usd ?? limit_usd)} again.`;
}

/** Null until the board has said what it is. */
export function limitView({ board, limitText, limitError, saving }: State): LimitView | null {
  const limit = board?.daily_limit;
  if (!limit) return null;
  const now = String(limit.limit_usd);
  const text = limitText ?? now;
  return {
    ...{ text, hint: hint(limit), canSave: !saving && text.trim() !== now, error: limitError },
    back: limit.usual_usd === undefined ? null : `Back to ${dollars(limit.usual_usd)}`,
  };
}

export interface LimitDeps {
  state: State;
  changed(): void;
  focus(selector: string): void;
  /** Saves it unless something else is being saved, and calls `keep` once the engine has. */
  save(today: string | null, keep: () => void): Promise<void>;
}

/** What the field's intents do. */
export function limitPart({ state, changed, focus, save }: LimitDeps) {
  async function put(today: string | null): Promise<void> {
    const typed = state.limitText;
    await save(today, () => {
      // What was typed since stays.
      if (state.limitText === typed) state.limitText = null;
    });
    // Also when it was refused: the button that was pressed is gone, or off meanwhile.
    focus(byTestId(IDS.limitInput));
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
