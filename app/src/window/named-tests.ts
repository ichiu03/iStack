// The existing tests a ticket or a draft names as changing, as a look draws them: the user's yes okays
// these and no others, so they are on show where it is given.
import type { NamedTest } from "../../../engine/src/api.ts";
import type { TestsView } from "./view.ts";

const UNREADABLE =
  "iStack can't read which existing tests this changes, so your yes okays none of them. Its “Changes tests” line has to be put right first: ask Alfred.";

/** Nothing for an issue that names none. */
export function testsView({ tests }: { tests?: NamedTest[] | null }): { tests?: TestsView } {
  if (tests === undefined) return {};
  return { tests: { rows: tests ?? [], warning: tests ? null : UNREADABLE } };
}
