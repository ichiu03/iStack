// What calls with Alfred have saved, for the window. On a call he is a Claude Code session following the
// /alfred skill, and this engine never talks to it: it reads the drafts folders the call saves as it
// goes, and leaves the answers the user types where the call looks. See docs/architecture.md, "Calls".
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { CALL_ANSWER_LENGTH, type CallsView } from "../api.ts";
import { Refusal } from "../conductor/store.ts";
import { plain } from "../review/plain.ts";
import { keep, waiting } from "./answers.ts";
import { checkouts } from "./checkouts.ts";
import { errorCode, isShut, kindOf, SHUT } from "./files.ts";
import { nameOf, readFolder } from "./record.ts";

/** The most folders looked at, the newest by name: a folder's name starts with its date. */
const MOST_FOLDERS = 100;
const MOST_SHOWN = 10;

const idOf = (folder: string) => createHash("sha256").update(folder).digest("hex").slice(0, 12);

const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(errorCode(error) ?? "");

/** What to say of a folder that couldn't be read: nothing once it is gone, and why when it is shut. */
function unread(folder: string, error: unknown): string[] {
  if (isMissing(error)) return [];
  if (isShut(error)) return [`Passed over ${nameOf(folder)}: it ${SHUT}.`];
  throw error;
}

interface Found {
  folders: string[];
  passed: string[];
}

const NOT_A_FOLDER = { link: "it is a link to elsewhere", other: "it isn't a drafts folder" };

/** `folder` if it is a real one, else why it was passed over; neither once it is gone. */
async function sorted(folder: string): Promise<Found> {
  const kind = await kindOf(folder);
  if (kind === "folder") return { folders: [folder], passed: [] };
  const why = NOT_A_FOLDER[kind === "link" ? "link" : "other"];
  return { folders: [], passed: kind ? [`Passed over ${nameOf(folder)}: ${why}.`] : [] };
}

const together = (all: Found[]): Found => ({
  folders: all.flatMap((one) => one.folders),
  passed: all.flatMap((one) => one.passed),
});

/** The drafts folders in one copy of the repo, newest first; those passed over with why. */
async function foldersIn(checkout: string): Promise<Found> {
  const outer = await sorted(join(checkout, ".alfred"));
  const drafts = outer.folders.length ? await sorted(join(checkout, ".alfred", "drafts")) : outer;
  const [dir] = drafts.folders;
  if (!dir) return drafts;
  const names = (await readdir(dir))
    .filter((name) => !name.startsWith("."))
    .sort()
    .reverse();
  const found = together(
    await Promise.all(names.slice(0, MOST_FOLDERS).map((name) => sorted(join(dir, name)))),
  );
  if (names.length > MOST_FOLDERS)
    found.passed.unshift(`Only the newest ${MOST_FOLDERS} drafts folders are read.`);
  return found;
}

export interface CallsDeps {
  settingsFile: string;
  /** The GitHub repo the engine works on. */
  repo: string;
}

async function findFolders({ settingsFile, repo }: CallsDeps): Promise<Found> {
  const { dirs, problem } = await checkouts(settingsFile, repo);
  const found = together(
    await Promise.all(
      dirs.map((dir) =>
        foldersIn(dir).catch((error) => ({ folders: [], passed: unread(dir, error) })),
      ),
    ),
  );
  return problem ? { ...found, passed: [problem, ...found.passed] } : found;
}

/** Everything calls have left unfinished, as saved this moment. */
export async function readCalls(deps: CallsDeps): Promise<CallsView> {
  const found = await findFolders(deps);
  const read = await Promise.all(
    found.folders.map(async (folder) => {
      const one = await readFolder(folder).catch((error: unknown) => ({
        intake: null,
        passed: unread(folder, error),
      }));
      return { ...one, id: idOf(folder) };
    }),
  );
  const intakes = read
    .flatMap(({ id, intake }) => (intake ? [{ id, ...intake }] : []))
    .sort((a, b) => b.saved_at.localeCompare(a.saved_at));
  const passed = [...new Set([...found.passed, ...read.flatMap((one) => one.passed)])];
  if (intakes.length > MOST_SHOWN)
    passed.push(`${intakes.length - MOST_SHOWN} older drafts folders aren't shown.`);
  return { intakes: intakes.slice(0, MOST_SHOWN), passed: passed.slice(0, MOST_SHOWN) };
}

/** The text of one line of an answer's entry, or a refusal when it isn't text. */
function line(body: Record<string, unknown>, field: "job" | "question"): string {
  const text = body[field];
  if (typeof text !== "string") throw new Refusal(400, `${field} must be text`);
  return plain(text.replace(/\s+/g, " "), 1_000);
}

function answerIn({ answer }: Record<string, unknown>): string {
  const text =
    typeof answer === "string"
      ? plain(answer.replace(/\r\n?|[\u2028\u2029]/g, "\n"), Number.POSITIVE_INFINITY, true).trim()
      : "";
  if (!text) throw new Refusal(400, "there is no answer in that");
  if (text.length > CALL_ANSWER_LENGTH)
    throw new Refusal(400, `an answer can have ${CALL_ANSWER_LENGTH} characters at most`);
  return text;
}

// One at a time, so a press sent twice finds its own answer there.
let writes: Promise<unknown> = Promise.resolve();

/**
 * Keeps an answer the user typed. The question goes with it as they saw it, so it counts even when the
 * call has reworded or settled that question meanwhile: the call decides what to make of it.
 */
export function answerCall(
  deps: CallsDeps,
  body: Record<string, unknown>,
  now: Date,
): Promise<CallsView> {
  const work = writes.then(async () => {
    const typed = {
      job: line(body, "job"),
      question: line(body, "question"),
      text: answerIn(body),
    };
    const { intakes } = await readCalls(deps);
    const folder = (await findFolders(deps)).folders.find((one) => idOf(one) === body.intake);
    if (!folder || !intakes.some(({ id }) => id === body.intake))
      throw new Refusal(404, "nothing is open there any more: say it on the call");
    const last = (await waiting(folder)).findLast(
      ({ job, question }) => job === typed.job && question === typed.question,
    );
    const why = last?.text === typed.text ? null : await keep(folder, typed, now);
    if (why) throw new Refusal(409, `${why}: say it on the call`);
    return readCalls(deps);
  });
  writes = work.catch(() => {});
  return work;
}
