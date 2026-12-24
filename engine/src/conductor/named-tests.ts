// The existing tests a ticket names as changing, in its `**Changes tests:**` line, which the user's yes to
// it covers: read here, and told to its worker. okayed-tests.ts holds a finished PR to them.
import type { NamedTest } from "../api.ts";
import { section } from "../review/markdown.ts";
import { BLOCK, LINE, plain } from "../review/plain.ts";

const LABEL = /^\*\*Changes tests:\*\*/;
/** The line written any way, anywhere. No `^`: that also matches after characters the run of marks holds. */
const SAID = /(?<![^\n])[^\w\n]*changes[^\S\n]+tests[^\w\n]*:/gi;
/** Where its wrapped text ends: an empty line, or one that starts something else. */
const NEXT = /^\s*(?:$|\*\*|[-+*] |#)/;
/** One file's path from the repo's root, and why: no folder (its name has an ending) and no pattern. */
const NAMED =
  /^`(?!\/)((?!(?:[^`\s]*\/)?\.{0,2}(?:\/|`))[^`\s*?{}|<>\\,;:"]*[^`\s*?{}|<>\\,;:"/]\.[\w-]+)`: +(\S.*)$/;
/** The longest path that is shown whole. A longer one can't be read: a yes covers only what it shows. */
export const MOST_SHOWN = LINE;
/** One more test, where none is read: in a reason, or after the line. A plain mention has no colon. */
const ANOTHER = /`[^`\s]+`[\s*_]*:|(?:^|\s)[^\s`/]+\/[^\s`]+:(?=\s|$)/;

/**
 * A ticket without its HTML comments, as `section` reads one: review/markdown.ts has its own, but the
 * guard locks that file.
 */
export const withoutComments = (ticket: string) => ticket.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

/**
 * The tests a ticket's line under Risk reason names: empty when it has no such line, and null when any
 * part of it can't be read, as `file-drafts.sh` refuses it then. What the user may not have meant is
 * never taken for okayed.
 */
function changedTests(ticket: string): NamedTest[] | null {
  const lines = withoutComments(ticket).match(SAID)?.length ?? 0;
  if (lines !== 1) return lines ? null : [];
  const under = section(ticket, "### Risk reason") ?? [];
  const at = under.findIndex((line) => LABEL.test(line));
  if (at < 0) return null;
  const after = under.slice(at + 1);
  const next = after.findIndex((line) => NEXT.test(line));
  const end = next < 0 ? after.length : next;
  if (ANOTHER.test(after.slice(end).join("\n"))) return null;
  const said = [under[at]?.replace(LABEL, ""), ...after.slice(0, end)].join(" ");
  const named = said
    .replace(/\s+/g, " ")
    .trim()
    .split(/; (?=`)/);
  const tests = named.flatMap((one) => {
    const [, path = "", why = ""] = NAMED.exec(one) ?? [];
    const whole = path !== "" && plain(path, MOST_SHOWN) === path;
    return whole && !ANOTHER.test(why) ? [{ path, why }] : [];
  });
  return tests.length === named.length ? tests : null;
}

/** The paths of the tests a ticket names as changing; none when its line can't be read. */
export const namedTests = (ticket: string | null | undefined): string[] =>
  (changedTests(ticket ?? "") ?? []).map(({ path }) => path);

/** Those tests as the window shows them before the user's yes: see BoardTicket's `tests`. */
export function shownTests(ticket: string | null): { tests?: NamedTest[] | null } {
  const tests = changedTests(ticket ?? "");
  if (tests?.length === 0) return {};
  const shown = tests?.map(({ path, why }) => ({ path, why: plain(why, BLOCK) }));
  return { tests: shown ?? null };
}

/** What the worker's brief says of the tests that were there before it. */
export function testsRule(ticket: string): string {
  const named = namedTests(ticket).map((path) => `\`${path}\``);
  const may = named.length
    ? `the user okayed changing only what is in ${named.join(", ")}, for the reason the
  ticket gives: don't rename or delete those either. Every other one`
    : `the ticket names none to change, so every one`;
  return `- Existing tests, the ones already on the default branch: ${may} stays as it is: don't edit, rename
  or delete it. If the ticket can't be done without that, it is impossible as written: name the test
  and say why. New tests are yours to add.`;
}
