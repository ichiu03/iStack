// Reads an attempt's usage from Claude Code transcripts (~/.claude/projects/<folder>/<session>.jsonl,
// subagents in <session>/subagents/). Other agents get their own reader behind TranscriptReader.
// Only numbers and ids leave this file: never message text.
import { access, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Tokens } from "./ledger.ts";

export interface TranscriptQuery {
  /** Keep the entries whose gitBranch is this branch (the default search over all transcripts). */
  branch?: string;
  /** Read this transcript and its subagents instead, whatever their gitBranch says. */
  transcript?: string;
  /** Keep entries at or after this time. */
  from?: Date;
  /** Keep entries before this time. */
  to?: Date;
  /** Leave out these messages (messageIds): those of an earlier run whose conversation this one is on. */
  without?: ReadonlySet<string>;
}

export interface AttemptUsage {
  models: string[];
  effort: string[];
  byModel: Record<string, Tokens>;
  tokens: Tokens;
  startedAt: string;
  endedAt: string;
  sessions: string[];
}

export interface TranscriptReader {
  agent: string;
  read(query: TranscriptQuery): Promise<AttemptUsage>;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  speed?: string;
  inference_geo?: string;
}

export interface Entry {
  type?: string;
  timestamp?: string;
  gitBranch?: string;
  sessionId?: string;
  effort?: string;
  message?: { id?: string; model?: string; usage?: Usage };
}

export function claudeCodeReader(projectsDir: string): TranscriptReader {
  return { agent: "claude-code", read: (query) => readUsage(projectsDir, query) };
}

async function readUsage(projectsDir: string, query: TranscriptQuery): Promise<AttemptUsage> {
  const { transcript, branch } = query;
  const files = transcript ? await withSubagents(transcript) : await allTranscripts(projectsDir);
  const needle = `"gitBranch":${JSON.stringify(branch)}`;
  const totals = new Totals(query.without);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    if (!transcript && !text.includes(needle)) continue;
    text.split("\n").forEach((line, index) => {
      if (line.trim() === "") return;
      const entry = parseEntry(line, file, index + 1);
      if (inWindow(entry, query) && (transcript || entry.gitBranch === branch)) totals.add(entry);
    });
  }
  return totals.result(query);
}

function parseEntry(line: string, file: string, number: number): Entry {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    throw new Error(`Transcript ${file} line ${number} is not valid JSON`);
  }
}

function inWindow(entry: Entry, { from, to }: TranscriptQuery): boolean {
  if (!from && !to) return true;
  const at = Date.parse(entry.timestamp ?? "");
  if (Number.isNaN(at)) return false;
  return (!from || at >= from.getTime()) && (!to || at < to.getTime());
}

async function jsonlIn(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => []);
  return names.filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
}

/** A session's transcript, and those of its helpers so far. */
export async function withSubagents(transcript: string): Promise<string[]> {
  const session = join(dirname(transcript), basename(transcript, ".jsonl"));
  return [transcript, ...(await jsonlIn(join(session, "subagents")))];
}

/** The transcript of session `session` in any project folder, or undefined when there is none. */
export async function findTranscript(projectsDir: string, session: string) {
  for (const folder of await readdir(projectsDir, { withFileTypes: true }).catch(() => [])) {
    const file = join(projectsDir, folder.name, `${session}.jsonl`);
    if (
      folder.isDirectory() &&
      (await access(file).then(
        () => true,
        () => false,
      ))
    )
      return file;
  }
  return undefined;
}

/**
 * The ids of every message a model wrote in a conversation's file, but for a last line cut off in the
 * middle, as a stopped run may leave one. Throws, with nothing of it in the
 * error, when it isn't one: a line that isn't JSON, or no such message.
 */
export async function messageIds(file: string): Promise<Set<string>> {
  const text = await readFile(file, "utf8").catch(() => "");
  const ids = new Set<string>();
  try {
    for (const line of text.split("\n").slice(0, -1)) {
      const { type, message } = line.trim() ? (JSON.parse(line) as Entry) : {};
      const wrote = type === "assistant" && message?.model !== "<synthetic>";
      if (wrote && message?.id) ids.add(message.id);
    }
  } catch {
    throw new Error("it can't be read");
  }
  if (!ids.size) throw new Error("it holds no answer of the agent's");
  return ids;
}

async function allTranscripts(projectsDir: string): Promise<string[]> {
  const files: string[] = [];
  for (const folder of await readdir(projectsDir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const sessions = await jsonlIn(join(projectsDir, folder.name));
    for (const session of sessions) files.push(...(await withSubagents(session)));
  }
  return files;
}

const zero = (): Tokens => ({
  input: 0,
  output: 0,
  cache_read: 0,
  cache_write_5m: 0,
  cache_write_1h: 0,
});

function tokensOf(usage: Usage): Tokens {
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  // Without the split, every cache write is a 5-minute one: the API's default lifetime.
  const write5m =
    usage.cache_creation?.ephemeral_5m_input_tokens ??
    (usage.cache_creation_input_tokens ?? 0) - write1h;
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cache_read: usage.cache_read_input_tokens ?? 0,
    cache_write_5m: write5m,
    cache_write_1h: write1h,
  };
}

const KINDS = Object.keys(zero()) as (keyof Tokens)[];

/** Adds them all, or throws and adds none, when any isn't a whole number of zero or more: `whose` says. */
function addTokens(into: Tokens, add: Tokens, whose: string): void {
  const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
  const bad = KINDS.find((key) => !isCount(add[key]) || !isCount(into[key] + add[key]));
  if (bad) throw new Error(`${whose} has a ${bad} token count that isn't one`);
  for (const key of KINDS) into[key] += add[key];
}

/** The most models an attempt is counted for, and names of other things: a transcript could hold any number. */
const MOST_MODELS = 20;
const MOST_NAMES = 1000;

function pushNew(list: string[], value: unknown): void {
  if (typeof value !== "string" || !value || list.length >= MOST_NAMES) return;
  if (!list.includes(value)) list.push(value);
}

/** What usage in fast mode or in the US alone is counted for while it goes on: no model has this name. */
export const NO_PRICE = "usage without a price";

/**
 * Sums the kept entries. Streaming writes one message on several lines: count each id once. The
 * conductor also feeds it a run's stream-json events, which have the same `assistant` shape.
 */
export class Totals {
  /** Messages that don't count here: another run's, paid for already. */
  readonly #without: ReadonlySet<string>;
  readonly #asDearest: boolean;
  seen = new Set<string>();
  models: string[] = [];
  effort: string[] = [];
  sessions: string[] = [];
  byModel: Record<string, Tokens> = {};
  first = Number.POSITIVE_INFINITY;
  last = Number.NEGATIVE_INFINITY;

  /**
   * `asDearest`: usage that the price table doesn't cover is counted for a model it doesn't have (NO_PRICE),
   * so that work that is going is seen (costSoFar); else it can't be counted, and throws.
   */
  constructor(without: ReadonlySet<string> = new Set(), asDearest = false) {
    this.#without = without;
    this.#asDearest = asDearest;
  }

  add(entry: Entry): void {
    if (this.#without.has(entry.message?.id ?? "")) return;
    const at = Date.parse(entry.timestamp ?? "");
    if (!Number.isNaN(at)) {
      this.first = Math.min(this.first, at);
      this.last = Math.max(this.last, at);
    }
    const { id, model, usage } = entry.message ?? {};
    if (entry.type !== "assistant" || !id || !model || !usage || model === "<synthetic>") return;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.#count(this.#pricedAs(model, usage, id), usage, `Message ${id}`);
    pushNew(this.models, model);
    pushNew(this.effort, entry.effort);
    pushNew(this.sessions, entry.sessionId);
  }

  /** The model whose price a message's tokens have. */
  #pricedAs(model: string, { speed, inference_geo }: Usage, id: string): string {
    if (speed !== "fast" && inference_geo !== "us") return model;
    if (this.#asDearest) return NO_PRICE;
    throw new Error(
      `Message ${id} used fast mode or US-only inference, which the price table doesn't cover`,
    );
  }

  /** Adds a message's tokens to its model's; throws, adding none, when they or it can't be counted. */
  #count(model: unknown, usage: Usage, whose: string): void {
    if (typeof model !== "string") throw new Error(`${whose} names no model`);
    const known = Object.hasOwn(this.byModel, model);
    if (!known && this.models.length >= MOST_MODELS) {
      throw new Error(`${whose} is from yet another model, past ${MOST_MODELS}`);
    }
    const used = known ? (this.byModel[model] as Tokens) : zero();
    addTokens(used, tokensOf(usage), whose);
    this.byModel[model] = used;
  }

  /** Every model's together. */
  get tokens(): Tokens {
    const tokens = zero();
    for (const used of Object.values(this.byModel)) addTokens(tokens, used, "The whole of it");
    return tokens;
  }

  result(query: TranscriptQuery): AttemptUsage {
    if (this.seen.size === 0) throw new Error(noUsageMessage(query));
    const { tokens } = this;
    const { models, effort, byModel, sessions } = this;
    const startedAt = new Date(this.first).toISOString();
    const endedAt = new Date(this.last).toISOString();
    return { models, effort, byModel, tokens, startedAt, endedAt, sessions };
  }
}

function noUsageMessage({ branch, transcript, from, to }: TranscriptQuery): string {
  const window = `${from ? ` from ${from.toISOString()}` : ""}${to ? ` to ${to.toISOString()}` : ""}`;
  if (transcript)
    return `Found no Claude Code usage in ${transcript}${window}. No row was written.`;
  return [
    `Found no Claude Code usage on branch "${branch}"${window}. No row was written.`,
    `Claude Code records the branch of the folder a session was launched in, so a worker launched`,
    `outside its worktree shows "HEAD". Name its transcript instead:`,
    `--transcript <session.jsonl>, with --from/--to (ISO times) if the session covered other work.`,
  ].join("\n");
}
