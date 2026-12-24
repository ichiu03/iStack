// What the window says of the changes iStack gives its own check that are wrong on purpose
// (engine/src/conductor/planted.ts): the switch for them, and each one the check passed, as a card
// under "Needs you" that opens on what was wrong. Pure. None of them is a ticket.
import type { CatchUp, PlantedMiss, PlantedSetting } from "../../../engine/src/api.ts";
import { quoted } from "./core-names.ts";
import type { State } from "./core-state.ts";
import type { Card, ReportGroup, SettingsView } from "./view.ts";

const ID = "planted-";

const missed = ({ board }: State): PlantedMiss[] => board?.planted?.missed ?? [];

/** The miss a card is of; null for a ticket's. */
export const missOf = (card: string): number | null =>
  card.startsWith(ID) ? Number(card.slice(ID.length)) : null;

/** A card for each miss the user hasn't seen, which stands above the tickets. */
export const missCards = (state: State): Card[] =>
  missed(state).map(({ id, title }) => ({
    ...{ id: `${ID}${id}`, number: "Check", title: "The final check passed a mistake" },
    ...{ selected: false, line: `Made on purpose: ${title}`, tag: null, tone: "problem" as const },
    agent: null,
  }));

/** What the open card says, while there is one: short, as a look shows four lines of a notice. */
export function missNotice(state: State) {
  const one = missed(state).find(({ id }) => id === state.miss);
  if (!one) return null;
  const text = `A test: the final check passed a change that was wrong on purpose. ${one.wrong} None of it is in your project.`;
  return { kind: "planted" as const, notice: { text, tone: "error" as const, action: "Got it" } };
}

/** What the last ones came to: "Of the last 5: 4 caught, 1 missed". */
function lately({ last }: PlantedSetting): string {
  const { caught, held, missed: passed, unknown } = last;
  const all = caught + held + passed + unknown;
  const parts = [
    ...[`${caught} caught`, ...(held ? [`${held} left to you`] : []), `${passed} missed`],
    ...(unknown ? [`${unknown} didn't finish`] : []),
  ];
  return all ? ` Of the last ${all}: ${parts.join(", ")}` : "";
}

/** The switch for them; none while the engine can't say. */
export function plantedToggle({ board, saving }: State): SettingsView["toggles"] {
  const setting = board?.planted;
  if (!setting) return [];
  const { planted, every } = setting;
  const on = planted === "on";
  const hint = on
    ? `After about every ${every} checks, iStack gives its final check a change that is wrong on purpose, and tells you if it passes. It counts toward the daily limit.${lately(setting)}`
    : "Off: nothing tests whether the final check still catches mistakes";
  return [
    { ...{ id: "planted", label: "Test the final check", hint }, ...{ on, disabled: saving } },
  ];
}

const NOWHERE = "It was never on GitHub, and none of it is in your project.";

/** The report's part on them. */
export const missGroup = (
  { planted_missed: all = [] }: CatchUp,
  when: (at: string) => string,
): ReportGroup => ({
  ...{ id: "planted", label: "Mistakes the final check passed" },
  entries: all.map((one) => ({
    ...{ id: `${ID}${one.id}`, number: "Check", title: one.title, tag: when(one.at) },
    ...{
      what: `Wrong on purpose, to test the final check: ${one.how}. The check passed it.`,
      advice: null,
    },
    ...{ risk: null, todo: null, why: one.wrong, proof: null, buttons: [], notes: [NOWHERE] },
    said: `The reviewer's own words: ${quoted(one.said)}`,
  })),
});
