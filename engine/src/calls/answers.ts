// The answers the user types to a call's open questions: `answers.md` in the call's own folder. Only the
// engine writes it, and only by adding a whole entry to its end; only the call writes `taken.txt`, the
// ids of the answers it has put to use (the skill's typed-answers.sh). So neither writes over the
// other, and an entry is read, there and here, only once its last line is in.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isShut, MOST_BYTES, readPlain, SHUT } from "./files.ts";

export interface Typed {
  id: string;
  job: string;
  question: string;
  text: string;
}

const fileOf = (folder: string) => join(folder, "answers.md");

/** `Job` and `Question` are one line each and the answer's lines are quoted, so none reads as another. */
function entry({ id, job, question, text }: Typed, at: string): string {
  const quoted = text.split("\n").map((line) => `> ${line}`);
  return [
    "",
    `## ${id} ${at}`,
    `Job: ${job}`,
    `Question: ${question}`,
    ...quoted,
    `End ${id}`,
    "",
  ].join("\n");
}

const ENTRY = /^## ([0-9a-f]{8}) \S+\nJob: (.*)\nQuestion: (.*)\n((?:>.*\n)+)End \1$/gm;

/** Every whole entry of an answers file, oldest first. */
export const typedIn = (file: string): Typed[] =>
  [...file.matchAll(ENTRY)].map(([, id = "", job = "", question = "", quoted = ""]) => ({
    ...{ id, job, question },
    text: quoted.trimEnd().replace(/^> ?/gm, ""),
  }));

const textOf = async (path: string) => {
  const read = await readPlain(path);
  return read && "text" in read ? read.text : "";
};

/** The answers typed for the call of `folder` that it hasn't put to use yet, oldest first. */
export async function waiting(folder: string): Promise<Typed[]> {
  const [answers, taken] = await Promise.all([
    textOf(fileOf(folder)),
    textOf(join(folder, "taken.txt")),
  ]);
  const used = new Set(taken.split("\n"));
  return typedIn(answers).filter(({ id }) => !used.has(id));
}

/** Adds an answer for the call of `folder`; answers why not when its file can't take one. */
export async function keep(
  folder: string,
  typed: Omit<Typed, "id">,
  now: Date,
): Promise<string | null> {
  const was = await readPlain(fileOf(folder));
  if (was && "why" in was) return `its answers.md ${was.why}`;
  const text = Buffer.from(
    entry({ id: randomBytes(4).toString("hex"), ...typed }, now.toISOString()),
  );
  if (Buffer.byteLength(was?.text ?? "") + text.length > MOST_BYTES)
    return "its answers.md is full";
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW } = constants;
  const file = await open(fileOf(folder), O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW).catch(
    (error: unknown) => {
      if (isShut(error)) return null;
      throw error;
    },
  );
  if (!file) return `its answers.md ${SHUT}`;
  try {
    // One write at the end of the file, so another engine's at the same moment lands beside it.
    const { bytesWritten } = await file.write(text);
    if (bytesWritten !== text.length) return "this Mac's disk is full";
    await file.sync();
    return null;
  } finally {
    await file.close();
  }
}
