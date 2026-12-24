// What Alfred answers: its JSON schema, and the checks that turn an answer into a question or drafts.
// Nothing in it is trusted: he read a repo and an issue that anyone may have written to. It comes out
// as plain, length-capped text with none of this machine's paths, or as what is wrong with it.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { findSecret } from "../conductor/secrets.ts";
import { ticketBrief } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import { type Schema, schemaErrors } from "../review/result.ts";
import type { AlfredRequest, Draft } from "./rows.ts";

/** The longest each may be, in characters. GitHub takes a body of 65,536. */
export const CAPS = { say: 1500, question: 1000, choice: 120, title: 200, body: 30_000, drafts: 8 };
/** What a ticket's `type:` label can say; `ticket-schema.md` has the same. */
export const TYPES = [
  ...["feature", "bugfix", "refactor", "chore", "test", "docs", "research", "migration"],
];
const CHOICES = { least: 2, most: 4 };

const text = (maxLength: number): Schema => ({ type: "string", maxLength });
const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: "object", properties, required, additionalProperties: false });

/** With drafts he may leave the question out: were it required, he would write them all again. */
export const ANSWER_SCHEMA: Schema = object(
  {
    say: text(CAPS.say),
    question: {
      ...object({
        text: text(CAPS.question),
        choices: { type: "array", maxItems: CHOICES.most, items: text(CAPS.choice) },
      }),
      type: ["object", "null"],
    },
    drafts: {
      type: "array",
      maxItems: CAPS.drafts,
      // Without a type he is told so (draftProblem), rather than made to write it all again.
      items: object(
        { title: text(CAPS.title), type: { type: "string", enum: TYPES }, body: text(CAPS.body) },
        ["title", "body"],
      ),
    },
  },
  ["say", "drafts"],
);

interface RawAnswer {
  say: string;
  question?: { text: string; choices: string[] } | null;
  drafts: Draft[];
}

/** An answer that can be used, or what Alfred must put right in it. */
export type Answer =
  | { question: { text: string; choices: string[] } }
  | { say: string; drafts: Draft[] }
  | { problem: string };

export interface AnswerTerms {
  /** Voice mode: questions carry no choices. */
  voice: boolean;
  /** He was to change one issue. */
  revises: boolean;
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
const unquoted = (title: string) => title.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

/** What is wrong with a draft, or null. */
function draftProblem({ title, body, type }: Draft, name: string, revises: boolean): string | null {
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

function drafted(raw: RawAnswer, { revises, folders }: AnswerTerms): Answer {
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
  return { say: clean(raw.say, CAPS.say, folders, true), drafts };
}

/** Checks an answer: one question, or drafts, never both or neither. */
export function readAnswer(answer: unknown, terms: AnswerTerms): Answer {
  const errors = schemaErrors(ANSWER_SCHEMA, answer, "answer");
  if (errors.length) return { problem: errors.slice(0, 3).join("; ") };
  const raw = answer as RawAnswer;
  const question = raw.question ?? null;
  if ((question === null) === (raw.drafts.length === 0)) {
    return { problem: "answer with one question or with drafts, not both and not neither" };
  }
  if (!question) return drafted(raw, terms);
  const asked = clean(question.text, CAPS.question, terms.folders, true);
  if (!asked) return { problem: "the question has no text" };
  const offered = question.choices.map((one) => clean(one, CAPS.choice, terms.folders));
  const choices = terms.voice ? [] : [...new Set(offered.filter(Boolean))];
  const enough = choices.length >= CHOICES.least;
  if (!terms.voice && !enough && !terms.last) {
    return { problem: "voice mode is off: give the question 2 to 4 different choices" };
  }
  return { question: { text: asked, choices: enough ? choices : [] } };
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
  const { goal, reasoning, done } = ticketBrief(body);
  return {
    ...{ title, goal: goal ?? "", reasoning: reasoning ?? "", done, body },
    number: request.revises,
  };
}
