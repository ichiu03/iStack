// One drafts folder of a call (`.alfred/drafts/<date>-<slug>/`, the /alfred skill's) as the window shows
// it. The call may be saving it right now, so what is half written shows as far as it got, and the next
// look has the rest. Its text is only ever data: plain, cut to a length, with no markup or links in it.
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CallIntake, CallJob } from "../api.ts";
import { section, withoutComments } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import { type Typed, waiting } from "./answers.ts";
import { type FileRead, readPlain } from "./files.ts";

const TITLE = 200;
const TEXT = 500;
/** The most shown of each: a call has a handful. */
const MOST = 30;
/** More than this in one folder isn't a call's. */
const MOST_FILES = 200;

/** A folder's name in words that can't run on: shown, never a path. */
export const nameOf = (folder: string) => plain(basename(folder), 80);

/** Text for people: one line, without markdown's emphasis or the addresses behind its links. */
const words = (text: string, max: number) =>
  plain(
    plain(text, 4 * max) // enough to cut from, and nothing here gets slow on a line made to be long
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const NOTHING = /^(?:none|nothing|no (?:open )?questions?)\b.{0,30}$/i;
const ASKS = /\?["')\]*_ ]{0,5}$/;

export interface OpenJob {
  title: string;
  notes: string[];
  questions: string[];
  /** Of its heading; 0 for none. */
  level: number;
}

type Line =
  { is: "job"; text: string; level: number } | { is: "questions" | "notes"; text: string };

/** A file's lines, each with the indented ones under it that go on with it. */
function wholeLines(file: string): string[] {
  const all: string[] = [];
  for (const line of file.split("\n").filter((one) => one.trim())) {
    const goesOn = /^\s/.test(line) && !BULLET.test(line) && !HEADING.test(all.at(-1) ?? "# ");
    if (goesOn) all.push(`${all.pop()} ${line.trim()}`);
    else all.push(line);
  }
  return all.map((line) => line.slice(0, 4 * TEXT));
}

const itemOf = (text: string, inJob: boolean): Line =>
  inJob || ASKS.test(text) ? { is: "questions", text } : { is: "job", text, level: 0 };

/** What a line of `open.md` is; `headed`: its jobs have headings, else its outer bullets are them. */
function lineOf(line: string, headed: boolean): Line | null {
  const [, marks, title = ""] = HEADING.exec(line) ?? [];
  if (marks) return { is: "job", text: title, level: marks.length };
  const [listed, indent, box = "", item = ""] = BULLET.exec(line) ?? [];
  const text = listed ? item : line.trim();
  if (box.trim() || NOTHING.test(text)) return null; // ticked, or says that nothing is open
  if (listed) return itemOf(text, headed || indent !== "");
  return { is: ASKS.test(text) ? "questions" : "notes", text };
}

const newJob = (title: string, level: number): OpenJob => ({
  ...{ title, level, notes: [], questions: [] },
});

/** The jobs of an `open.md`, each a heading with a list of its open questions; also looser ones. */
export function openJobs(file: string): OpenJob[] {
  const lines = wholeLines(withoutComments(file));
  const headed = lines.some((line) => HEADING.test(line));
  const jobs: OpenJob[] = [];
  for (const line of lines.flatMap((one) => lineOf(one, headed) ?? [])) {
    if (line.is === "job") jobs.push(newJob(line.text, line.level));
    else {
      if (!jobs.length) jobs.push(newJob("", 0));
      jobs.at(-1)?.[line.is].push(line.text);
    }
  }
  return jobs.filter(({ level, notes, questions }, i) => {
    const under = jobs[i + 1]?.level ?? 0;
    return notes.length || questions.length || under <= level; // else it is the page's own heading
  });
}

/** The jobs as shown, each question with the last answer typed to it that the call hasn't read. */
function shownJobs(file: string, typed: Typed[]): CallJob[] {
  return openJobs(file)
    .slice(0, MOST)
    .map((job) => {
      const title = words(job.title, TITLE);
      const questions = job.questions.slice(0, MOST).map((question) => {
        const text = words(question, TEXT);
        const answer = typed.findLast((one) => one.job === title && one.question === text);
        return { text, answer: answer?.text ?? null };
      });
      return { title, note: words(job.notes.join(" "), TEXT) || null, questions };
    });
}

const FRONT = /^---\r?\n([\s\S]{0,4000}?)\r?\n---\r?\n/;

/** A draft as shown; null when it has no title yet, or isn't a ticket. */
function shownDraft(number: string, file: string): CallIntake["drafts"][number] | null {
  const front = FRONT.exec(file);
  const title = /^title:[ \t]*(.*)$/m.exec(front?.[1] ?? "")?.[1]?.replace(/^(["'])(.*)\1$/, "$2");
  if (!front || !title?.trim()) return null;
  const goal = section(file.slice(front[0].length), "### Goal")?.join(" ") ?? "";
  return { number, title: words(title, TITLE), goal: words(goal, TEXT) || null };
}

/** What one look at a folder found; null when nothing in it is unfinished. */
export interface FolderRead {
  intake: Omit<CallIntake, "id"> | null;
  passed: string[];
}

const DRAFT = /^(\d+).*\.md$/;

/** Reads one drafts folder. Nothing in it is written, and nothing outside it is read. */
export async function readFolder(folder: string): Promise<FolderRead> {
  const name = nameOf(folder);
  const files = await readdir(folder);
  if (files.length > MOST_FILES)
    return { intake: null, passed: [`Passed over ${name}: it has too many files.`] };
  const passed: string[] = [];
  const saved: number[] = [];
  const textOf = (file: string, read: FileRead | null): string => {
    if (!read) return "";
    if ("text" in read) {
      saved.push(read.at);
      return read.text;
    }
    passed.push(`Passed over ${plain(file, 80)} in ${name}: it ${read.why}.`);
    return "";
  };
  const read = async (file: string) => textOf(file, await readPlain(join(folder, file)));

  const [open, filed, typed] = await Promise.all([
    read("open.md"),
    read("filed.txt"),
    waiting(folder),
  ]);
  const done = new Set(filed.split("\n").map((line) => line.split(" ")[0]));
  const left = files.filter((file) => !done.has(DRAFT.exec(file)?.[1] ?? "") && DRAFT.test(file));
  const drafts: CallIntake["drafts"] = [];
  for (const file of left.sort().slice(0, MOST)) {
    const at = passed.length;
    const draft = shownDraft(DRAFT.exec(file)?.[1] ?? "", await read(file));
    if (draft) drafts.push(draft);
    else if (passed.length === at)
      passed.push(`Passed over ${plain(file, 80)} in ${name}: it isn't a draft with a title yet.`);
  }
  const jobs = shownJobs(open, typed);
  const shown = new Set(
    jobs.flatMap((job) => job.questions.map((one) => key(job.title, one.text))),
  );
  const answered = typed
    .filter((one) => !shown.has(key(one.job, one.question)))
    .map(({ question, text }) => ({ question, answer: text }));
  if (!jobs.length && !left.length) return { intake: null, passed };
  const saved_at = new Date(Math.max(0, ...saved)).toISOString();
  return { intake: { name, saved_at, jobs, answered, drafts }, passed };
}

const key = (job: string, question: string) => JSON.stringify([job, question]);
