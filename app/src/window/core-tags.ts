// Agents' name tags: who is on a ticket, for its card and its page, and the list of names the user
// edits in the settings.
import type { BoardTicket, NamesSetting } from "../../../engine/src/api.ts";
import { byTestId } from "./core-focus.ts";
import type { State } from "./core-state.ts";
import { type AgentView, type Handlers, IDS, type NamesView } from "./view.ts";

const DID = { builder: "built", reviewer: "reviewed" } as const;

/** Its agent has planned it, or is at that, and has built nothing: the user hasn't okayed a plan. */
const hasOnlyPlan = ({ plan }: BoardTicket) => plan !== undefined && plan.step !== "okayed";

/** Everyone named who builds or reviews the ticket, or did. */
export const agentsOn = (ticket: BoardTicket): AgentView[] =>
  (["builder", "reviewer"] as const).flatMap((role) => {
    const agent = ticket[role];
    if (!agent) return [];
    const doing = role === "builder" && hasOnlyPlan(ticket) ? "planned" : DID[role];
    const [first = "", ...rest] = doing;
    const did = agent.working ? `Being ${doing}` : `${first.toUpperCase()}${rest.join("")}`;
    return [{ role, label: `${did} by`, ...agent }];
  });

/** Who is at work on the ticket now. */
export const atWork = (ticket: BoardTicket): string | null =>
  agentsOn(ticket).find((agent) => agent.working)?.name ?? null;

/** Text with something to read in it: the engine drops the rest (engine/src/names.ts). */
const NAMED = /[^\s,\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u;

export const namesView = ({ names, nameText, namesError, saving }: State): NamesView => ({
  ...{ list: names?.names ?? [], starting: names?.starting ?? true, text: nameText },
  ...{ canAdd: names !== null && !saving && NAMED.test(nameText), error: namesError },
});

const removeButton = (name: string) => byTestId(IDS.removeName, `[data-id="${CSS.escape(name)}"]`);

export interface NamesDeps {
  state: State;
  changed(): void;
  /** Moves focus to what the selector finds, now or once a redraw makes it (Focus.to). */
  focus(selector: string): void;
  /** Saves the whole list, unless something else is being saved, then keeps what the engine saved. */
  save(names: string[], keep: (saved: NamesSetting) => void): Promise<void>;
}

/** What the list's intents do. */
export function namesPart({ state, changed, focus, save }: NamesDeps) {
  return {
    typeName: ({ text }) => {
      Object.assign(state, { nameText: text, namesError: null });
      changed();
    },
    addName: () => {
      if (!namesView(state).canAdd) return;
      const [was, text] = [state.names?.names ?? [], state.nameText];
      return save([...was, text], (saved) => {
        state.names = saved;
        focus(byTestId(IDS.nameInput));
        // What was typed stays when it wasn't added, and what was typed since always does.
        if (saved.names.length === was.length) {
          state.namesError = `${text.trim()} is on the list already`;
        } else if (state.nameText === text) state.nameText = "";
      });
    },
    removeName: ({ name }) => {
      const was = state.names?.names ?? [];
      const at = was.indexOf(name);
      if (at < 0) return;
      return save(was.toSpliced(at, 1), (saved) => {
        state.names = saved;
        // Its button is gone: on to the next one, or to the field after the last.
        const next = was[at + 1] ?? was[at - 1];
        focus(next === undefined ? byTestId(IDS.nameInput) : removeButton(next));
      });
    },
    startingNames: () =>
      save([], (saved) => {
        state.names = saved;
        focus(byTestId(IDS.nameInput));
      }),
  } satisfies Handlers;
}
