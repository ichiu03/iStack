// Alfred's words while he still writes them, for the window: the one line he says before he reads,
// then his answer's question or `say`. Never a draft: the answer is read only as far as those two,
// from its start, so in any other order nothing of it shows. Nor a part of a secret: the word being
// written is held back until it is whole, and once the scan finds something none of it shows.
import { homedir } from "node:os";
import { findSecret } from "../conductor/secrets.ts";
import type { StreamEvent } from "../review/claude.ts";
import { CAPS, clean } from "./answer.ts";

/** The longest his first line may be: one spoken sentence. */
const MOST_OPENING = 300;
/** Characters of an answer looked through; his words come first in it, his drafts after. */
const MOST_READ = 12_000;

const TEXT = String.raw`"((?:[^"\\]|\\u[0-9a-fA-F]{4}|\\[^u])*)("?)`;
const START = String.raw`^\s*\{\s*"say"\s*:\s*`;
const SAY = new RegExp(START + TEXT);
const QUESTION = new RegExp(
  String.raw`${START}"(?:[^"\\]|\\.)*"\s*,\s*"question"\s*:\s*\{\s*"text"\s*:\s*${TEXT}`,
);

/** Text as far as it is written, and whether that is all of it. */
interface Written {
  text: string;
  whole: boolean;
}

/** The question or `say` of an answer's JSON as far as it is written; null before either has begun. */
function spoken(json: string): Written | null {
  const found = [QUESTION, SAY].map((part) => part.exec(json)).find((match) => match?.[1]);
  if (!found) return null;
  try {
    return { text: JSON.parse(`"${found[1]}"`) as string, whole: found[2] !== "" };
  } catch {
    return { text: "", whole: false };
  }
}

/** The line he opens with; one that starts like a draft or an answer isn't speech. */
function opening({ text, whole }: Written): Written {
  const [line = "", ...more] = text.trimStart().split("\n");
  if (/^[^\p{L}\p{N}"'“‘]/u.test(line)) return { text: "", whole: false };
  return { text: line, whole: whole || more.length > 0 };
}

/** `text` without the end that may be the start of one of `paths`, whose names can have spaces. */
function beforePath(text: string, paths: string[]): string {
  for (const path of paths) {
    for (let length = path.length - 1; length > 0; length--) {
      if (text.endsWith(path.slice(0, length))) return text.slice(0, -length);
    }
  }
  return text;
}

/** What may be shown of his words; null when they hold what looks like a secret. */
function showable({ text, whole }: Written, max: number, folders: string[]): string | null {
  const all = clean(text, Number.POSITIVE_INFINITY, folders, true);
  if (findSecret(all)) return null;
  if (whole) return all.slice(0, max);
  const last = Math.max(0, all.lastIndexOf(" "), all.lastIndexOf("\n"));
  const written = /[ \n]$/.test(text) ? all : all.slice(0, last);
  return beforePath(written, [homedir(), ...folders])
    .slice(0, max)
    .trimEnd();
}

/** Follows one run of claude, giving `show` what the user may see of his words each time it changes. */
export function listener(folders: string[], show: (words: string) => void) {
  const opened: Written = { text: "", whole: false };
  let json = "";
  let openings = 0;
  let writing: "opening" | "answer" | null = null;
  let shown = "";

  function begin({ type, name }: NonNullable<StreamEvent["content_block"]>): void {
    writing = null;
    if (type === "text" && openings++ === 0) writing = "opening";
    if (type !== "tool_use" || name !== "StructuredOutput") return;
    writing = "answer";
    json = ""; // a second one takes the place of one that didn't fit the schema
  }

  function add({ text = "", partial_json = "" }: NonNullable<StreamEvent["delta"]>): void {
    if (writing === "opening" && opened.text.length < MOST_READ) opened.text += text;
    if (writing === "answer" && json.length < MOST_READ) json += partial_json;
  }

  function words(): string {
    const answer = spoken(json);
    const said = answer && showable(answer, Math.max(CAPS.say, CAPS.question), folders);
    if (answer && said === null) return "";
    return said || (showable(opening(opened), MOST_OPENING, folders) ?? "");
  }

  return ({ type, content_block, delta }: StreamEvent): void => {
    if (type === "content_block_start" && content_block) begin(content_block);
    else if (type === "content_block_delta" && delta) add(delta);
    else if (type === "content_block_stop") opened.whole ||= writing === "opening";
    else return;
    const now = words();
    if (now !== shown) show(now);
    shown = now;
  };
}
