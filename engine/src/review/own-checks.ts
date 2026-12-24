// Keeps the fresh agent's own check code from whoever wrote the change (fresh-agent.ts): a builder who
// has seen a check can shape code to it. Everything of a review that leaves the engine (the PR's
// comment, the store, a fix's brief, an error) goes through `hidden` first.

const LEFT_OUT = "(left out: the check's own code)";
/** Shorter lines say nothing of a check: a brace, `});`. */
const SHORTEST = 8;
/** A line of prose can be part of a longer line of code by chance; a longer one isn't. */
const PART = 16;

/** Text as compared: no spacing, quotes or backslashes, which quoting and JSON change. */
const bare = (text: string) => text.replace(/[\s\\"'`]+/g, "");

/** A function that takes every line of `code` out of a text, whole, in part, or run together. */
export function hidden(code: string[]): (text: string) => string {
  const lines = new Set(code.flatMap((text) => text.split("\n")).map(bare));
  const own = [...lines].filter((line) => line.length >= SHORTEST);
  const isOwn = (line: string) => {
    const said = bare(line);
    return own.some((one) => said.includes(one) || (said.length >= PART && one.includes(said)));
  };
  return (text) => {
    const kept = text.split("\n").map((line) => (isOwn(line) ? LEFT_OUT : line));
    return kept.filter((line, at) => line !== LEFT_OUT || kept[at - 1] !== LEFT_OUT).join("\n");
  };
}
