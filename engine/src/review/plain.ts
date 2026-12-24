// Untrusted text (a PR's, a reviewer's) made plain, for the app, a terminal or a brief.

/** The length one line of it is cut to. */
export const LINE = 300;
/** The length a block of it is cut to. */
export const BLOCK = 4000;

/** Untrusted text as one line in quotation marks of iStack's own, which nothing in it can close. */
export const quoted = (text: string, max = LINE): string =>
  `\u201c${plain(text, max).replace(/[\u201c-\u201f\u2033\u2036\u275d\u275e\u301d-\u301f\uff02]/g, '"')}\u201d`;

/**
 * Untrusted text as plain text: no control or bidi-override characters (a terminal escape or a
 * reversed line), cut to `max` characters. Newlines survive only in a block.
 */
export function plain(text: string, max = LINE, block = false): string {
  const banned = block
    ? /[^\P{Cc}\n]|[\u202a-\u202e\u2066-\u2069]/gu
    : /\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu;
  const clean = text.replace(banned, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
