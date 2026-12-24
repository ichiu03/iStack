// The last words of an agent whose run ended without a pull request, from the run's log: Claude Code's
// final message, which the log has between its `result:` line and `SAID_ALL` (claude-worker.ts,
// `resultLines`), so nothing the engine writes later is ever taken for it. It is where an agent says why
// it stopped. Untrusted text: whoever shows it hides paths and secrets first.
import { tail } from "../lines.ts";

const RESULT = /^result: .+, \$\S+ estimated\b/;
/** What the log says right after an agent's final message, also when that was empty. */
export const SAID_ALL = "(that was all it said)";
/** What the engine wrote after it in a log from before that line: no new words need adding. */
const CLOSING =
  /^(?:snapshot: |stderr: |stdin: |killed \d+ process|couldn't (?:open its PR|push to|check its|update PR|remove its clone)|its PR #\d|PR #\d+ .*so nothing was pushed$|ledger: \$|no ledger row: |ended(?:: | elsewhere$)|it says the ticket has a problem$|it listed \d+ other problem|(?:saved|couldn't save all) its work: )/;

/** An agent's final message; null when its run never got to one, or it said nothing. */
export async function lastWords(log: string): Promise<string | null> {
  const lines = await tail(log, 400);
  const from = lines.findLastIndex((line) => RESULT.test(line)) + 1;
  if (from === 0) return null;
  const rest = lines.slice(from);
  const marked = rest.lastIndexOf(SAID_ALL);
  const to = marked < 0 ? rest.findIndex((line) => CLOSING.test(line)) : marked;
  return (to < 0 ? rest : rest.slice(0, to)).join("\n").trim() || null;
}

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" });

/** The first `most` sentences of a text, without markdown's marks, in at most `max` characters. */
export function firstSentences(text: string, most: number, max: number): string {
  const bare = text
    .replace(/^\s*(?:#{1,6}|[-*+]|>)\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const said = [...SENTENCES.segment(bare)].slice(0, most).map(({ segment }) => segment);
  const short = said.join("").trim();
  return short.length > max ? `${short.slice(0, max - 1).trimEnd()}…` : short;
}
