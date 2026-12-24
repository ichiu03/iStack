// What Alfred answers: its JSON schema, and the checks that turn an answer into a question or drafts.
// Nothing in it is trusted: he read a repo and an issue that anyone may have written to. It comes out
// as plain, length-capped text with none of this machine's paths, or as what is wrong with it.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { ALFRED_KINDS, type AlfredQuestion } from "../api.ts";
import { shownTests } from "../conductor/named-tests.ts";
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

export const text = (maxLength: number): Schema => ({ type: "string", maxLength });
export const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({ type: "object", properties, required, additionalProperties: false });

const choices: Schema = { type: "array", maxItems: CHOICES.most, items: text(CAPS.choice) };
const ASKED = { text: text(CAPS.question), choices };
const kind: Schema = { type: "string", enum: ALFRED_KINDS };
const TYPED = { ...ASKED, kind, recommended: choices };

/** With drafts he may leave the question out: were it required, he would write them all again. */
const answerWith = (question: Schema): Schema =>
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
    },
    ["say", "drafts"],
  );

/** What he is held to: when the user types, his question says of what kind it is. */
export const answerSchema = (voice: boolean) => answerWith(object(voice ? ASKED : TYPED));
/** What is read of it: a question that doesn't say its kind takes one choice. */
const READ = answerWith(object(TYPED, ["text", "choices"]));

type Asked = Omit<AlfredQuestion, "id">;

interface RawAnswer {
  say: string;
  question?: Asked | null;
  drafts: Draft[];
}

/** An answer that can be used, or what Alfred must put right in it. */
export type Answer = { question: Asked } | { say: string; drafts: Draft[] } | { problem: string };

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

/** Checks an answer: one question, or drafts, never both or neither. */
export function readAnswer(answer: unknown, terms: AnswerTerms): Answer {
  const errors = schemaErrors(READ, answer, "answer");
  if (errors.length) return { problem: errors.slice(0, 3).join("; ") };
  const raw = answer as RawAnswer;
  const question = raw.question ?? null;
  if ((question === null) === (raw.drafts.length === 0)) {
    return { problem: "answer with one question or with drafts, not both and not neither" };
  }
  return question ? asked(question, terms) : drafted(raw, terms);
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
    ...shownTests(body),
    number: request.revises,
  };
}
