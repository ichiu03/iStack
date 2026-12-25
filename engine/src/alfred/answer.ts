// What Alfred answers: its JSON schema, and the checks that turn an answer into a question or drafts.
// Nothing in it is trusted: he read a repo and an issue that anyone may have written to. It comes out
// as plain, length-capped text with none of this machine's paths, or as what is wrong with it.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { ALFRED_KINDS, type AlfredQuestion, ROUGH_KINDS } from "../api.ts";
import { shownTests } from "../conductor/named-tests.ts";
import { findSecret } from "../conductor/secrets.ts";
import { readRows } from "../mistakes.ts";
import { section, ticketBrief } from "../review/markdown.ts";
import { BLOCK, plain } from "../review/plain.ts";
import { type Schema, schemaErrors } from "../review/result.ts";
import type { RoughAsk } from "../rough/rows.ts";
import { inert, MOST_ROWS, namesPath, type Past, type SaidMistake } from "./mistakes.ts";
import type { AlfredRequest, Draft } from "./rows.ts";

/** The longest each may be, in characters. GitHub takes a body of 65,536. */
export const CAPS = { say: 1500, question: 1000, choice: 120, title: 200, body: 30_000, drafts: 8 };
/** What a ticket's `type:` label can say; `ticket-schema.md` has the same. */
export const TYPES = [
  ...["feature", "bugfix", "refactor", "chore", "test", "docs", "research", "migration"],
];
const CHOICES = { least: 2, most: 4 };

export const text = (maxLength: number): Schema => ({ type: "string", maxLength });
export const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: "object", properties, required, additionalProperties: false });

const choices: Schema = { type: "array", maxItems: CHOICES.most, items: text(CAPS.choice) };
const ASKED = { text: text(CAPS.question), choices };
const kind: Schema = { type: "string", enum: ALFRED_KINDS };
const TYPED = { ...ASKED, kind, recommended: choices };

const number: Schema = { type: ["integer", "null"], minimum: 1 };
/** The corrections of the request, whole each time, in public words; see SaidMistake. */
const MISTAKES: Schema = {
  type: "array",
  maxItems: MOST_ROWS,
  items: object({
    ...{ entry: number, what: text(300), fix: text(200), kind: text(80) },
    ...{ files: { type: "array", maxItems: 4, items: text(150) }, ticket: number, like: number },
  }),
};

/** What he may say of mistakes in a repo that logs them; see Drafted. */
const LOG: Record<string, Schema> = {
  mistakes: MISTAKES,
  log: { type: "boolean" },
  drop: { type: "array", maxItems: 60, items: { type: "integer", minimum: 1 } },
};

/** What he may have made to settle his question; see RoughAsk. */
const ROUGH: Record<string, Schema> = {
  rough: {
    ...object({
      kind: { type: "string", enum: [...ROUGH_KINDS] },
      ...{ title: text(120), ask: text(4_000) },
    }),
    type: ["object", "null"],
  },
};

/** With drafts he may leave the question out: were it required, he would write them all again. */
const answerWith = (question: Schema, more: Record<string, Schema> = {}): Schema =>
  object(
    {
      say: text(CAPS.say),
      question: { ...question, type: ["object", "null"] },
      drafts: {
        type: "array",
        maxItems: CAPS.drafts,
        // Without a type he is told so (draftProblem), rather than made to write it all again.
        items: object(
          { title: text(CAPS.title), type: { type: "string", enum: TYPES }, body: text(CAPS.body) },
          ["title", "body"],
        ),
      },
      ...more,
    },
    ["say", "drafts"],
  );

/**
 * What he is held to: when the user types, his question says of what kind it is. `logs`: the repo
 * keeps a log of mistakes. `makes`: rough versions can be made for him.
 */
export const answerSchema = (voice: boolean, logs: boolean, makes = false) =>
  answerWith(object(voice ? ASKED : TYPED), { ...(logs && LOG), ...(makes && ROUGH) });
/** What is read of it: a question that doesn't say its kind takes one choice. */
const READ = answerWith(object(TYPED, ["text", "choices"]), { ...LOG, ...ROUGH });

type Asked = Omit<AlfredQuestion, "id">;

interface RawAnswer {
  say: string;
  question?: Asked | null;
  drafts: Draft[];
  mistakes?: SaidMistake[];
  log?: boolean;
  drop?: number[];
  rough?: RoughAsk | null;
}

/** Drafts and what he says of mistakes; with no drafts, only that. */
export interface Drafted {
  say: string;
  drafts: Draft[];
  /** The request's corrections, null when he left them as they were. */
  mistakes: SaidMistake[] | null;
  /** The user asked for the log's ticket now. */
  log: boolean;
  /** Which of the logged mistakes he was shown the user wants dropped, from 1. */
  drop: number[];
}

/** An answer that can be used, or what Alfred must put right in it. */
export type Answer = { question: Asked; rough?: RoughAsk | null } | Drafted | { problem: string };

export interface AnswerTerms {
  /** Voice mode: questions carry no choices. */
  voice: boolean;
  /** He was to change one issue. */
  revises: boolean;
  /** The mistakes he was shown to compare a correction with; null when the repo logs none. */
  past: Past[] | null;
  /** Whether he answers with only corrections: he may, he must (the log's own ticket), or he can't. */
  alone: "may" | "must" | "never";
  /** Whether the repo has a file or folder. */
  has: (path: string) => boolean;
  /** Folders of this run, whose paths mustn't reach a public issue. */
  folders: string[];
  /** His last try: a question without choices will do, as the user can always answer in words. */
  last: boolean;
}

/**
 * Untrusted text as plain text without what a reader can't see (`\p{Cf}`: zero-width and tag
 * characters could carry words to the worker who gets the ticket that the user never saw), and
 * without this run's folders or the user's home folder.
 */
export function clean(raw: string, max: number, folders: string[], block = false): string {
  let kept = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/\p{Cf}/gu, "");
  for (const folder of folders) kept = kept.replaceAll(`${folder}/`, "").replaceAll(folder, "");
  return plain(kept.replaceAll(homedir(), "~"), max, block).trim();
}

/** What `file-drafts.sh` takes off a title: quotes around the whole of it. */
export const unquoted = (title: string) =>
  title.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

/** What is wrong with a draft, or null. */
export function draftProblem(
  { title, body, type }: Draft,
  name: string,
  revises: boolean,
): string | null {
  const secret = findSecret(`${title}\n${body}`);
  if (secret) return `${name} holds what looks like ${secret}: leave it out`;
  if (!title) return `${name} has no title`;
  if (!(type || revises || /^### Type$/m.test(body))) return `${name} has no "type"`;
  // The three the user is shown; the script checks the sections labels come from.
  if (ticketBrief(body).text !== null) {
    return `${name} needs the sections ### Goal, ### Why and ### Done criteria, as the schema has them`;
  }
  if (revises && /#T\d/.test(body))
    return `${name} names a draft (#T), but there is only this ticket`;
  return null;
}

/** What is wrong with the log's ticket as the engine wrote it, or null: the user must see all of it. */
export function logProblem(draft: Draft): string | null {
  const why = section(draft.body, "### Why") ?? [];
  if (why.join("\n").trim().length > BLOCK) {
    return "the mistakes are too long together to be shown whole: say each in fewer words";
  }
  return draftProblem(draft, "the log's ticket", false);
}

/** What is wrong with a check's ticket he changed, or null: the user must see the rows it adds. */
export function checkProblem({ body }: Draft): string | null {
  const why = (section(body, "### Why") ?? []).join("\n");
  const shown = why.trim().length <= BLOCK && readRows(why).length === readRows(body).length;
  if (shown) return null;
  return "the rows the engine adds under ### Why of ticket 1 aren't shown whole: use fewer words there, and leave no comment or code block open";
}

/** A path from the repo's root, with nothing in it that could end the code mark it goes in. */
const IN_REPO = /^(?!.*\.\.)[\w.@-]+(\/[\w.@-]+)*\/?$/;

/** One correction made fit for a public file, or what is wrong with it. */
function mistakeOf(
  { what, fix, kind, files, ...raw }: SaidMistake,
  { folders, has }: AnswerTerms,
): SaidMistake | { problem: string } {
  const texts = [clean(what, 300, folders), clean(fix, 200, folders), clean(kind, 80, folders)];
  const secret = findSecret(texts.join("\n"));
  if (secret) return { problem: `a mistake holds what looks like ${secret}: leave it out` };
  if (texts.some(namesPath)) {
    return { problem: "a mistake names a path of a machine: name files from the repo's root only" };
  }
  const [did = "", instead = "", named = ""] = texts.map(inert);
  if (!(did && instead && named)) return { problem: 'a mistake needs "what", "fix" and "kind"' };
  const own = files.filter((one) => IN_REPO.test(one) && has(one));
  return { ...raw, what: did, fix: instead, kind: named, files: own };
}

/**
 * The corrections, null when he gave none or the repo logs none, or what is wrong with them. On his
 * last try one that can't be used is left out where there are drafts, so it doesn't cost the user those.
 */
function corrections(
  { mistakes, drafts }: RawAnswer,
  terms: AnswerTerms,
): SaidMistake[] | null | { problem: string } {
  if (!mistakes || !terms.past) return null;
  const read = mistakes.map((one) => mistakeOf(one, terms));
  const wrong = read.find((one) => "problem" in one);
  if (wrong && !(terms.last && drafts.length)) return wrong;
  return read.flatMap((one) => ("problem" in one ? [] : [one]));
}

function drafted(raw: RawAnswer, terms: AnswerTerms): Answer {
  const { revises, folders } = terms;
  if (revises && raw.drafts.length > 1) {
    return { problem: "this request changes one ticket: answer with that one draft" };
  }
  const drafts = raw.drafts.map(({ title, body, type }) => ({
    ...(type && { type }),
    title: unquoted(clean(title, CAPS.title, folders)),
    body: clean(body, CAPS.body, folders, true),
  }));
  for (const [i, draft] of drafts.entries()) {
    const problem = draftProblem(draft, `draft ${i + 1}`, revises);
    if (problem) return { problem };
  }
  const mistakes = corrections(raw, terms);
  if (mistakes && "problem" in mistakes) return mistakes;
  const asks = { log: Boolean(raw.log && terms.past), drop: raw.drop ?? [] };
  return { say: clean(raw.say, CAPS.say, folders, true), drafts, mistakes, ...asks };
}

/** His question as the user gets it, or what is wrong with it. */
function asked(raw: Asked, { voice, last, folders }: AnswerTerms): Answer {
  const text = clean(raw.text, CAPS.question, folders, true);
  if (!text) return { problem: "the question has no text" };
  const cleaned = (list: string[]) => [
    ...new Set(list.map((one) => clean(one, CAPS.choice, folders)).filter(Boolean)),
  ];
  const choices = voice ? [] : cleaned(raw.choices);
  if (choices.length < CHOICES.least) {
    if (voice || last) return { question: { text, choices: [] } };
    return { problem: "voice mode is off: give the question 2 to 4 different choices" };
  }
  const named = cleaned(raw.recommended ?? []);
  if (raw.kind === "tick_all" && !last && named.some((one) => !choices.includes(one))) {
    return { problem: '"recommended" must repeat choices of the question, word for word' };
  }
  return { question: { text, choices, ...ofKind(raw.kind, choices, named) } };
}

/** What says how a question's choices are answered; only ticks have some marked as recommended. */
function ofKind(kind: Asked["kind"], choices: string[], named: string[]): Partial<Asked> {
  if (kind !== "tick_all") return kind ? { kind } : {};
  return { kind, recommended: choices.filter((one) => named.includes(one)) };
}

/** Whether he answers with only what the user says of mistakes, where he may. */
function onlyMistakes(raw: RawAnswer, { past, alone }: AnswerTerms): boolean {
  if (!past || raw.question || raw.drafts.length || alone === "never") return false;
  if (alone === "must") return raw.mistakes !== undefined;
  const log = raw.log && past.some(({ waits }) => waits);
  return Boolean(raw.mistakes?.length || raw.drop?.length || log);
}

/** What is wrong with the parts he answered with, or null: one question, or drafts, never both. */
function partsProblem(raw: RawAnswer, terms: AnswerTerms): string | null {
  if (onlyMistakes(raw, terms)) return null;
  if (terms.alone === "must" && !raw.question) {
    return 'this request is only the log\'s ticket: answer with "drafts" empty and the whole list in "mistakes"';
  }
  if (Boolean(raw.question) !== (raw.drafts.length === 0)) {
    return "answer with one question or with drafts, not both and not neither";
  }
  return null;
}

/** Checks an answer: a question, drafts, or only corrections where he may answer so. */
export function readAnswer(answer: unknown, terms: AnswerTerms): Answer {
  const errors = schemaErrors(READ, answer, "answer");
  if (errors.length) return { problem: errors.slice(0, 3).join("; ") };
  const raw = answer as RawAnswer;
  const problem = partsProblem(raw, terms);
  if (problem) return { problem };
  if (!raw.question) return drafted(raw, terms);
  return { ...asked(raw.question, terms), ...(raw.rough && { rough: raw.rough }) };
}

/** The user's words as kept: control characters gone, line breaks kept. */
export const userText = (raw: string, max: number) => plain(raw.trim(), max, true);

/** A draft's place in its request, as its file's name and `#T<NN>` have it. */
export const place = (index: number) => String(index + 1).padStart(2, "0");

/**
 * The mark a new issue ends with, unseen when GitHub shows it: how a later try finds an issue whose
 * number never came back. Its id is random, so nobody can have written it before.
 */
export const mark = (request: string, at: string) => `<!-- istack:alfred ${request}/${at} -->`;

/** A draft's whole body as it is filed. */
export function filedBody({ id, revises, drafts }: AlfredRequest, index: number): string {
  const body = drafts[index]?.body ?? "";
  return revises === null ? `${body}\n\n${mark(id, place(index))}` : body;
}

/** Stands for exactly these drafts. */
export function versionOf(request: AlfredRequest): string | null {
  const { id, drafts, revises, base } = request;
  if (drafts.length === 0) return null;
  const whole = JSON.stringify([id, revises, base, drafts]);
  return createHash("sha256").update(whole).digest("hex").slice(0, 16);
}

/** One draft as the window shows it. */
export function shownDraft(request: AlfredRequest, index: number) {
  const { title = "" } = request.drafts[index] ?? {};
  const body = filedBody(request, index);
  const { goal, reasoning, text: _, ...rest } = ticketBrief(body);
  return {
    ...{ title, goal: goal ?? "", reasoning: reasoning ?? "", ...rest, body },
    ...shownTests(body),
    number: request.revises,
  };
}
