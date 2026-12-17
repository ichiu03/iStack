// The one kind of page the window may open, in the user's browser: a ticket's GitHub issue. The
// URL comes from the window, so it is checked whole, character by character, before it leaves.

/**
 * `https://github.com/<owner>/<repo>/issues/<n>` and nothing else: no user, port, query, fragment,
 * encoding, dot segments, whitespace or other scheme, and ASCII digits only. (`$` without the `m`
 * flag matches only at the very end, so a newline can't hide a second URL.)
 */
const ISSUE =
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/(?!\.\.?\/)[A-Za-z0-9._-]+\/issues\/[1-9][0-9]*$/;

export function isIssueUrl(url: string): boolean {
  if (!ISSUE.test(url)) return false;
  // Belt and braces: the URL parser must read it back unchanged.
  return URL.canParse(url) && new URL(url).href === url;
}
