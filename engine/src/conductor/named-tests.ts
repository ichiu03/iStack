// The existing tests a ticket names as changing, in its `**Changes tests:**` line, which the user's yes to
// it covers: read here, and told to its worker. okayed-tests.ts holds a finished PR to them.
import { section } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";

const LABEL = /^\*\*Changes tests:\*\*/;
/** Where its wrapped text ends: an empty line, or one that starts something else. */
const NEXT = /^\s*(?:$|\*\*|[-+*] |#)/;
/** A path from the repo's root, and why. */
const NAMED = /^`(?!\/)((?!(?:[^`\s]*\/)?\.{0,2}(?:\/|`))[^`\s]+)`: +\S/;

/**
 * The paths a ticket's line under Risk reason names, or none when any part of it can't be read, as
 * `file-drafts.sh` refuses it then: what the user may not have meant is never taken for okayed.
 */
export function namedTests(ticket: string | null | undefined): string[] {
  const under = section(ticket ?? "", "### Risk reason") ?? [];
  const at = under.findIndex((line) => LABEL.test(line));
  if (at < 0 || under.filter((line) => LABEL.test(line)).length > 1) return [];
  const after = under.slice(at + 1);
  const end = after.findIndex((line) => NEXT.test(line));
  const said = [under[at]?.replace(LABEL, ""), ...after.slice(0, end < 0 ? undefined : end)];
  const paths = said
    .join(" ")
    .trim()
    .split(/;\s+(?=`)/)
    .map((one) => NAMED.exec(one)?.[1]);
  return paths.every((path) => path !== undefined) ? paths : [];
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
