// No raw agent or model id reaches the screen: the engine names most of what it says plainly, and
// this does the rest (a log line, a review's notes, an engine's refusal).
import type { BoardTicket } from "../../../engine/src/api.ts";
import type { State } from "./core-state.ts";

/** Every raw id the window has met, with its plain name; longest first, so a part never wins. */
function known({ board, agents }: State): [string, string][] {
  const names = new Map<string, string>();
  for (const { agent, model, id, name } of board?.choices ?? []) {
    names.set(`${agent}/${model}`, name).set(id, name);
  }
  for (const { route, run, model } of board?.tickets ?? []) {
    if (route?.model && model) names.set(route.model, model);
    if (run) names.set(run.attempt.model, run.model);
  }
  for (const { name, label } of agents) names.set(name, label);
  return [...names].sort(([a], [b]) => b.length - a.length);
}

const escaped = (id: string) => id.replace(/[^\w-]/g, "\\$&");

/** The ids to put in words: not one that is a plain word already, such as "codex". */
const rawIds = (state: State) => known(state).filter(([id]) => /[-/\d]/.test(id));

const named = (text: string, id: string, name: string) =>
  text.replace(new RegExp(`(?<![\\w/-])${escaped(id)}(?![\\w/-])`, "g"), name);

/** The text with each id it holds in words; a path or branch around one becomes "…". */
export const plainText = (state: State, text: string): string =>
  rawIds(state).reduce(
    (said, [id, name]) =>
      named(said, id, name).replace(new RegExp(`\\S*${escaped(id)}\\S*`, "g"), "…"),
    text,
  );

/** A full log with each id in words and its paths as they are; quick enough for a long one. */
export const plainLog = (state: State, log: string): string =>
  rawIds(state).reduce((said, [id, name]) => named(said, id, name), log);

/** The model a ticket is worked on with, and its effort: "Opus 5.6, medium effort"; and that it isn't the usual. */
export function modelLine({ run, model, route, not_usual }: BoardTicket): string | null {
  const name = run?.model ?? model;
  const effort = run?.attempt.effort ?? route?.effort;
  if (!name || !effort) return name;
  return `${name}, ${effort} effort${not_usual ? ` (${not_usual})` : ""}`;
}

/** What the done check says when a proof row leads nowhere, for one who hasn't seen that row. */
const NO_PROOF_NAMED = "its row names no test file, CI step or screenshot";

/**
 * What the agent wrote in its proof row for an item it says it couldn't prove: the row (`claim`)
 * without the numbers of its items and the table's bars.
 */
export const saidUnproven = (claim: string): string =>
  claim
    .replace(/^[\s*_#|>-]*(?:C\d+\b(?:[\s*_|:.,)&/\u2013\u2014-]|and\b)*)+/, "")
    .replace(/(?:\s*\|\s*)+/g, ", ")
    .replace(/[\s,]+$/, "");

/** Why an item of the definition of done isn't proven. */
export const plainProof = (why: string): string =>
  why === NO_PROOF_NAMED ? "the agent didn't say which test or picture shows this" : why;

/** Somebody else's words, never to be taken for iStack's: only iStack closes them. */
export const quoted = (words: string): string => `“${words.replace(/[“”]/g, '"')}”`;
