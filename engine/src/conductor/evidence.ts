// What a run showed before it handed in: videos and pictures of the real window on sample data, and
// what commands printed, as `prove.ts` (.claude/skills/verify-istack) leaves them in its outbox. The
// engine takes them once the run ended, however it did, and keeps them on this Mac, beside the ticket
// store, never on GitHub. Untrusted: a run's agent could write any of it. Nothing wrong with it ever
// fails a run: then it isn't kept, and the note says why. See docs/architecture.md, "Proof on the real
// app".
import { lstat, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt, Shown, ShownFile, ShownKind } from "../api.ts";
import { plain } from "../review/plain.ts";
import { outbox } from "./claude-worker.ts";
import { handedText } from "./handed-in.ts";
import { readUntrusted } from "./isolation.ts";

/** Where a run's proofs go, a folder each; its commands have it as $EVIDENCE. */
export const evidenceDir = (log: string) => `${outbox(log)}/evidence`;

/** The script that makes them, in a repo that has it: iStack's own. */
export const PROVE = ".claude/skills/verify-istack/prove.ts";

const MB = 1024 * 1024;
/** The most that is kept: of a run in all, of its proofs, and of one file of each kind. */
export const SHOWN_LIMITS = {
  bytes: 12 * MB,
  proofs: 30,
  ...{ video: 8 * MB, picture: 3 * MB, output: 128 * 1024 },
} satisfies Record<ShownKind | "bytes" | "proofs", number>;
/** The most of a proof's own description, and of its steps. */
const PROOF_BYTES = 256 * 1024;
const MOST_STEPS = 200;
/** The most characters of a step, an answer or a file's words. */
const WORDS = 500;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** What a file's name and its first bytes must be, for what it says it is. */
const KINDS: Record<ShownKind, { name: RegExp; starts: string }> = {
  video: { name: /^[\w-]{1,60}\.webm$/, starts: "1a45dfa3" },
  picture: { name: /^[\w-]{1,60}\.png$/, starts: "89504e470d0a1a0a" },
  output: { name: /^[\w-]{1,60}\.txt$/, starts: "" },
};
/** Whether a path in the evidence folder is one the engine would keep. */
export const isShownPath = (path: string): boolean => {
  const [name = "", file = "", ...more] = path.split("/");
  const known = file === "proof.json" || Object.values(KINDS).some((one) => one.name.test(file));
  return NAME.test(name) && known && more.length === 0;
};

/** One proof as it will be kept, with its files' bytes. */
export interface Taken {
  shown: Shown;
  bytes: Map<string, Buffer>;
}

const isText = (value: unknown): value is string => typeof value === "string";
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === "object" && one !== null) : [];

/** The proof in a folder's proof.json, its words cleaned; throws why it can't be taken. */
function readShown(text: string, name: string, clone: string): Shown {
  const said = JSON.parse(text) as Record<string, unknown>;
  const words = (value: unknown) =>
    handedText(isText(value) ? value : "", clone, WORDS).replace(/\s*\n\s*/g, " / ");
  const at = isText(said.at) ? Date.parse(said.at) : Number.NaN;
  if (said.v !== 1 || Number.isNaN(at)) throw new Error("its description can't be read");
  const files = listOf(said.files).flatMap(({ file, kind, says }): ShownFile[] => {
    if (!isText(file) || !isText(kind) || !Object.hasOwn(KINDS, kind)) return [];
    const known = kind as ShownKind;
    return KINDS[known].name.test(file) ? [{ file, kind: known, says: words(says) }] : [];
  });
  const steps = listOf(said.steps).map(({ line, ok, answer }) => ({
    ...{ line: words(line), ok: ok === true, answer: words(answer) },
  }));
  return {
    ...{ v: 1, name, at: new Date(at).toISOString() },
    commit: isText(said.commit) && /^[0-9a-f]{40}$/.test(said.commit) ? said.commit : "",
    changed: said.changed !== false,
    steps: steps.slice(0, MOST_STEPS),
    ok: said.ok === true && steps.length > 0 && steps.every((one) => one.ok),
    files: [...new Map(files.map((one) => [one.file, one])).values()],
  };
}

/** A file's bytes as they are kept: a video or a picture as it is, an output with its words cleaned. */
async function readFileOf(path: string, kind: ShownKind, clone: string): Promise<Buffer> {
  const bytes = await readUntrusted(path, SHOWN_LIMITS[kind]);
  if (!bytes?.length) throw new Error("it is empty or gone");
  if (!bytes.toString("hex", 0, 8).startsWith(KINDS[kind].starts))
    throw new Error(`it isn't a ${kind}`);
  if (kind !== "output") return bytes;
  return Buffer.from(handedText(bytes.toString(), clone, SHOWN_LIMITS.output));
}

const isFolder = async (path: string) =>
  (await lstat(path).catch(() => null))?.isDirectory() === true;

/** What was taken of a run so far, and what may still be: its room in bytes. */
interface Taking {
  taken: Taken[];
  notes: string[];
  room: number;
}

/** Does `take`, or notes why `what` isn't kept. */
async function orNote(to: Taking, what: string, take: () => Promise<void>): Promise<void> {
  await take().catch((error: Error) => {
    to.notes.push(`${what} isn't kept: ${plain(error.message, WORDS)}.`);
  });
}

/** Takes one proof, `dir`, with those of its files that can be. */
async function takeProof(to: Taking, dir: string, name: string, clone: string): Promise<void> {
  if (!(await isFolder(dir))) throw new Error("it isn't a folder");
  const text = await readUntrusted(join(dir, "proof.json"), PROOF_BYTES);
  if (!text) throw new Error("it was never finished");
  const shown = readShown(text.toString(), name, clone);
  const bytes = new Map<string, Buffer>();
  for (const { file, kind } of shown.files) {
    await orNote(to, `${name}/${file}`, async () => {
      const got = await readFileOf(join(dir, file), kind, clone);
      if (got.length > to.room) throw new Error("the run's evidence is over its limit");
      to.room -= got.length;
      bytes.set(file, got);
    });
  }
  shown.files = shown.files.filter(({ file }) => bytes.has(file));
  to.taken.push({ shown, bytes });
}

/** Where a run's evidence is read: beside its outbox, where no sandbox lets what still runs there write. */
export const takenDir = (log: string) => `${outbox(log)}.evidence`;

/**
 * What a run that has ended showed, checked and cleaned, and what of it isn't kept. Moves it out of the
 * run's reach first (takenDir), for the caller to delete.
 */
export async function takeShown({
  log,
  worktree,
}: Pick<Attempt, "log" | "worktree">): Promise<Omit<Taking, "room">> {
  const dir = takenDir(log);
  const to: Taking = { taken: [], notes: [], room: SHOWN_LIMITS.bytes };
  // One that is there already is from an engine that stopped as it kept it.
  if (!(await isFolder(dir))) await rename(evidenceDir(log), dir).catch(() => {});
  if (!(await isFolder(dir))) return to;
  const names = (await readdir(dir)).filter((name) => NAME.test(name)).sort();
  if (names.length > SHOWN_LIMITS.proofs)
    to.notes.push(`It left ${names.length} proofs, of which ${SHOWN_LIMITS.proofs} are kept.`);
  for (const name of names.slice(0, SHOWN_LIMITS.proofs))
    await orNote(to, name, () => takeProof(to, join(dir, name), name, worktree));
  return to;
}

/**
 * Whether these show a bug and then its fix: some steps failed on a commit with nothing changed on it,
 * and the same ones, to their end, all worked on later code.
 */
export function showsFix(all: readonly Shown[]): boolean {
  const same = (old: Shown, now: Shown) =>
    now.steps.length >= old.steps.length &&
    old.steps.every(({ line }, i) => line === now.steps[i]?.line);
  return all.some(
    (old) =>
      !old.ok &&
      !old.changed &&
      old.steps.length > 0 &&
      all.some((now) => now.ok && (now.changed || now.commit !== old.commit) && same(old, now)),
  );
}
