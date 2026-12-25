// What a run is told of questions about the product: how to put one to the user, and what they said to those
// its ticket has had. The same words are in its brief, and beside it while it works (answersFile).
import { join } from "node:path";
import { quotedWords } from "./brief.ts";
import { outbox, playbooksDir } from "./claude-worker.ts";
import {
  LONG,
  MOST_ANSWERS,
  MOST_QUESTIONS,
  type Question,
  type Refused,
} from "./question-rows.ts";

/** Where a run writes its questions; `log` is the run's. */
export const questionsFile = (log: string) => `${outbox(log)}/questions.json`;
/** Where iStack answers them while it works: among what the agent may only read. */
export const answersFile = (log: string) => join(playbooksDir(log), "answers.md");

/** What a run that builds is told of asking; for a run that may not, nothing. */
export const askProduct = (log: string): string => `## A question about the product
A question of what the product should do, that the ticket doesn't answer and where a wrong guess means real
rework, may go to the user: that one alone. How it is built is yours to decide, and looks, words and order are
questions of taste, as above.
- With the Write tool, list it in \`${questionsFile(log)}\`: \`[{"question": "...", "pick": "what you would
  do", "others": ["...", "..."], "why": "what a wrong guess would mean doing again", "waits": ["C2"]}]\`, with 1 to ${MOST_ANSWERS - 1}
  others. \`waits\` names the ticket's done criteria that hang on it, C1 for its first. Plain words only: one
  that names code, a file or a path isn't taken, nor a question over ${LONG.question} characters or an answer over
  ${LONG.option}. A ticket gets ${MOST_QUESTIONS} at most.
- It pauses only what waits for it. Go on with everything else, prove it, and hand its parts in as below.
- Never wait for the answer. Read \`${answersFile(log)}\` before each part, and once more right before you write the
  big pull request's text or end: what the user said, or why iStack didn't take a question, is there. With no
  such file, nothing is yet. If what you read later changes the work, write that text again after.
- When only what waits is left, commit all you have and end, without asking for the big pull request. You go
  on in this conversation once they have answered. That is no failed try, but ending with nothing done of what
  doesn't wait is one.
- If you ask for the big pull request with one still open, your own pick stands, and the user is shown it as a
  question of taste.
`;

function said({ by, answer, options, waits }: Question): string {
  if (by === "user") {
    return `The user's answer, in their own words. Do as it says; where the ticket has changed since, the ticket counts:\n\n${quotedWords(answer ?? "", 8_000)}`;
  }
  if (by === "agent") {
    return `Nobody answers this one. Go on with your own answer, quoted, which the user is shown as a question of taste:\n\n${quotedWords(options[0] ?? "", 500)}`;
  }
  const what = waits.length ? ` (${waits.join(", ")})` : "";
  return `Not answered yet. Leave what waits for it${what}, go on with the rest, and don't ask it again.`;
}

/** What became of the ticket's questions, and which weren't taken: "" for none. */
export function questionsNews(asked: Question[], refused: Refused[] = []): string {
  if (!asked.length && !refused.length) return "";
  const each = asked.map(
    (one) => `You asked, quoted:\n\n${quotedWords(one.question, 500)}\n\n${said(one)}`,
  );
  const not = refused.map(
    ({ question, why }) =>
      `Not put to the user, quoted:\n\n${quotedWords(question || "(the whole file)", 500)}\n\nWhy: ${why}.`,
  );
  return `## Your questions to the user\n${[...each, ...not].join("\n\n")}\n`;
}
