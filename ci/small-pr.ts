// Which pull requests are iStack's small ones: one piece of a ticket, on its way into that ticket's own
// branch. Their CI runs and a fresh agent checks them; the checks for `main` run on the one big pull request
// they add up to. A PR counts as small by the branch it comes from, and only while it goes into that
// ticket's branch: from the same branch into `main`, `build/…` or anywhere else it gets every check.

/** The branch of a small PR: its ticket, the run that handed it in, and its number there. */
export const pieceBranch = (ticket: number, run: number, n: number): string =>
  `istack/${ticket}/piece/${run}-${n}`;

const PIECE = /^istack\/(\d+)\/piece\/\d+-\d+$/;

/** Whether a branch is one a small PR comes from. */
export const isPieceBranch = (branch: string): boolean => PIECE.test(branch);

/** Whether a PR from `head` into `base`, two branches of this repo, is a small one; not while `base` isn't known. */
export function isSmallPr(head: string, base = ""): boolean {
  const ticket = PIECE.exec(head)?.[1];
  return ticket !== undefined && base.startsWith(`istack/${ticket}/`) && !PIECE.test(base);
}
