// Whether a pull request's description disputes something a check found: the line its builder is asked to
// write (brief.ts), or one close to it. Reading one that isn't there only asks more agents, so whatever isn't
// plainly nothing counts. See docs/architecture.md, "The group".

/** What a line may start with before its words: a quote's, a list's, a number's, a box's or a cell's mark. */
const MARKS = /^(?:[\s>|]|[-*+]\s|\d{1,3}[.)]\s|\[[ xX]\]\s)+/;
/** Of a line without its bold, code and heading marks: `Disputed`, which finding, and where the reason starts. */
const DISPUTED =
  /^disputed\b(?:\s+(?:findings?|problems?|points?|items?))?\s{0,9}(?:\([^)]{0,99}\)|#?\d{1,3})?\s{0,9}(?:[:|–—-]|$)(.*)$/i;
/** The word set apart from what comes after it, which may then go without a colon. */
const SET_APART = /^[*_`]{1,4}disputed\b[^*_`]{0,99}[*_`]{1,4}(.*)$/i;
const HEADING = /^(#{1,6})\s/;
/** Another of the lines an agent writes beside it. */
const OTHER_LABEL = /^(?:fixed|done|resolved|addressed|changed|added|tests?)\b[^:]{0,40}:/i;

const NOTHING = /^(?:none|nothing|no|nil|n\/a)$/;
/** With these around it, such a word still says that nothing is disputed. */
const BESIDE =
  /^(?:none|nothing|of|them|these|those|the|all|any|both|is|are|was|were|has|have|been|to|here|this|time|everything|every|one|i|agree|with|and|it)$/;
const SETTLED = /^(?:fixed|left|disputed?|disputes)$/;
/** "None of these are problems" is a dispute; "no problems left" isn't. */
const FINDING = /^(?:findings?|problems?|points?|items?)$/;

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}/']+/gu) ?? [];

/** Whether it says that nothing is disputed, or says nothing. */
function saysNothing(text: string): boolean {
  const [first, ...rest] = words(text);
  if (first === undefined) return true;
  const has = (what: RegExp) => rest.some((one) => what.test(one));
  const known = rest.every((one) => [BESIDE, SETTLED, FINDING].some((what) => what.test(one)));
  return NOTHING.test(first) && known && (has(SETTLED) || !has(FINDING));
}

/** Without HTML comments, which nobody who reads the description sees. */
const shown = (body: string) =>
  body
    .split("-->")
    .map((part, i, all) => (i < all.length - 1 ? part.replace(/<!--[\s\S]*$/, "") : part))
    .join("");

const bare = (text: string) => text.replace(/[*_`]/g, "").trim();

/** What a line says after `Disputed`, "" for nothing yet; undefined for a line with none. */
function saidIn(line: string): string | undefined {
  const text = line.replace(HEADING, "");
  // In a table it may be any cell.
  const cells = text.includes("|")
    ? text.split("|").map((_, i, all) => all.slice(i).join("|"))
    : [];
  for (const one of [text, ...cells.slice(0, 20)]) {
    const start = one.replace(MARKS, "");
    const said = DISPUTED.exec(bare(start)) ?? SET_APART.exec(start);
    if (said) return bare(said[1] ?? "").replace(/^[\s|]+|[\s|]+$/g, "");
  }
  return undefined;
}

/** Whether the line after an empty `Disputed` says nothing for it: another part of the description. */
function startsAnother(line: string, next: string): boolean {
  const [own, other] = [line, next].map((one) => HEADING.exec(one)?.[1]?.length);
  if (other !== undefined) return own === undefined || other <= own;
  return OTHER_LABEL.test(bare(next));
}

/** Whether a line of the body disputes something, there or on the next line that says anything. */
export function disputes(body: string): boolean {
  const lines = shown(body)
    .split("\n")
    .map((line) => (line.trim().startsWith("|") ? line.trim() : line.replace(MARKS, "").trim()))
    .filter((line) => words(line).length);
  return lines.some((line, i) => {
    const said = saidIn(line);
    if (said === undefined) return false;
    if (said) return !saysNothing(said);
    const next = lines[i + 1] ?? "";
    return !startsAnother(line, next) && !saysNothing(next);
  });
}
