// The existing tests a ticket names as changing, in its `**Changes tests:**` line, which the user's yes to
// it covers: read here, and told to its worker. okayed-tests.ts holds a finished PR to them.
import type { NamedTest } from "../api.ts";
import { section } from "../review/markdown.ts";
import { BLOCK, plain } from "../review/plain.ts";

const LABEL = /^\*\*Changes tests:\*\*/;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** The line written any way, anywhere. */
const SAID = /^[^\w\n]*changes tests[^\w\n]*:/gim;
/** Where its wrapped text ends: an empty line, or one that starts something else. */
const NEXT = /^\s*(?:$|\*\*|[-+*] |#)/;
/** A path from the repo's root, and why. */
const NAMED = /^`(?!\/)((?!(?:[^`\s]*\/)?\.{0,2}(?:\/|`))[^`\s]+)`: +(\S.*)$/;
/** One more test, where none is read: in a reason, or after the line. A plain mention has no colon. */
const ANOTHER = /`[^`\s]+`[\s*_]*:|(?:^|\s)[^\s`/]+\/[^\s`]+:(?=\s|$)/;

/**
 * The tests a ticket's line under Risk reason names: empty when it has no such line, and null when any
 * part of it can't be read, as `file-drafts.sh` refuses it then. What the user may not have meant is
 * never taken for okayed.
 */
function changedTests(ticket: string): NamedTest[] | null {
  if (!ticket.replace(COMMENT, "").match(SAID)) return [];
  const under = section(ticket, "### Risk reason") ?? [];
  const at = under.findIndex((line) => LABEL.test(line));
  if (at < 0 || under.filter((line) => LABEL.test(line)).length > 1) return null;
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
    return path && !ANOTHER.test(why) ? [{ path, why }] : [];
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
  const shown = tests?.map(({ path, why }) => ({ path: plain(path), why: plain(why, BLOCK) }));
  return { tests: shown ?? null };
}

/** What the worker's brief says of the tests that were there before it. */
export function testsRule(ticket: string): string {
  const named = namedTests(ticket).map((path) => `\`${plain(path, 200)}\``);
  const may = named.length
    ? `the user okayed changing only ${named.join(", ")}, for the reason the ticket gives.
  Every other one`
    : `the ticket names none to change, so every one`;
  return `- Existing tests, the ones already on the default branch: ${may} stays as it is: don't edit, rename
  or delete it. If the ticket can't be done without that, it is impossible as written: name the test
  and say why. New tests are yours to add.`;
}
