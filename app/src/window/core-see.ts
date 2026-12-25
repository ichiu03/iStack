// What a finished ticket's work looks like, for a user who wants to see it for themselves: the app to
// try, a command with what it prints, or a check from before and after; and how far trying it is.
import type {
  BoardTicket,
  CriterionEvidence,
  Proof,
  ShownRun,
  ToSee,
  TryState,
} from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { proofOf, type State } from "./core-state.ts";
import type { DoneRow, SeeView, TicketAction } from "./view.ts";

const toSee = (ticket: BoardTicket, state: State): ToSee | null =>
  proofOf(state, ticket)?.page?.see ?? null;

/** The try going on, or the last one, when it is of this ticket's pull request. */
const tryOf = ({ pr }: BoardTicket, { board }: State): TryState | null =>
  pr !== null && board?.trying?.pr === pr ? board.trying : null;

const LEADS: Record<ToSee["kind"], string> = {
  app: "“Try it” opens this version of iStack on sample data, never your own.",
  command:
    "Its pull request says to type this in a terminal, in a copy of the repo that has this change. iStack didn't run it, so read it first.",
  check:
    "There is nothing to click. Its pull request says it ran this check. iStack didn't run it.",
};
const LEAD_WEB =
  "“Try it” starts this version of the app and opens it in your browser, on made-up data, never your own.";
const STEPS_BY = "Its pull request says to do this. iStack didn't check the steps.";
const CONFIRMED =
  "GitHub ran all tests of this kind on this version too, this one included, and they passed. What is printed here is the pull request's own word.";

const GOING: Record<TryState["phase"], (says: string) => string> = {
  preparing: (says) => `Getting it ready, which takes a few minutes. ${says}`,
  open: (says) => says,
  stopping: (says) => says,
  closed: (says) => says,
  left: (says) => says,
  died: (says) => says,
  failed: (says) => `It didn't open: ${says}`,
};
const TONES: Record<TryState["phase"], NonNullable<SeeView["trying"]>["tone"]> = {
  ...{ preparing: "live", open: "live", stopping: "live", closed: "normal", left: "problem" },
  ...{ died: "problem", failed: "problem" },
};

const leadOf = ({ kind, checks, web }: ToSee) =>
  kind === "check" && !checks.length ? null : web ? LEAD_WEB : LEADS[kind];

/** Null until what there is to see has been read, and for a ticket that isn't finished. */
export function seeView(ticket: BoardTicket, state: State): SeeView | null {
  const see = toSee(ticket, state);
  if (!see) return null;
  const words = (text: string) => plainText(state, text);
  const run = (one: ShownRun) => ({ ...one, output: words(one.output) });
  const trying = see.kind === "app" ? tryOf(ticket, state) : null;
  return {
    lead: leadOf(see),
    stepsBy: see.own ? STEPS_BY : null,
    ...{ steps: see.steps, runs: see.runs.map(run), missing: see.missing, risk: see.risk },
    checks: see.checks.map(({ before, after, confirmed }) => ({
      before: before && run(before),
      after: after && run(after),
      confirmed: confirmed ? CONFIRMED : null,
    })),
    trying: trying && {
      text: words(GOING[trying.phase](trying.says)),
      tone: TONES[trying.phase],
    },
  };
}

/** The button that opens it, or the one that closes it again; none when there is no app to try. */
export function tryActions(ticket: BoardTicket, state: State): TicketAction[] {
  if (toSee(ticket, state)?.kind !== "app") return [];
  const phase = tryOf(ticket, state)?.phase;
  if (phase === "stopping") return [];
  return phase === "preparing" || phase === "open" ? ["closeTry"] : ["tryIt"];
}

/** What the engine's notes on a proof mean, for one who hasn't read the checks. */
const NOTES: [RegExp, string][] = [
  [
    /^at the head; `(?:Run |Every part of )?(.{1,80})` (passed|didn't pass)\b.*$/,
    "GitHub ran “$1”, all tests of its kind, on this version, and it $2.",
  ],
  [/^CI (?:step|job)\b.* (passed|didn't pass) on run \d+$/, "GitHub ran it, and it $1."],
  [/^in CI's e2e-results on run \d+$/, "GitHub took this picture while testing this version."],
  [/^not in CI's e2e-results on run \d+$/, "GitHub's checks took no such picture."],
  [/^not in the head commit$/, "There is no such test in this version."],
  [/^CI hasn't run on the head$/, "GitHub's checks haven't run on this version."],
];

function cameOut({ name, note }: Proof): string {
  const known = NOTES.find(([pattern]) => pattern.test(note));
  return `${name}: ${known ? note.replace(...known) : note}`;
}

/** The pull request's row for a part, without its number and marks: "C1 | It opens: `a.test.ts`". */
const claimWords = (claim: string) =>
  claim
    .replace(/^[\s*_#|>-]*C\d{1,3}\b[\s*_:|.-]*/, "")
    .replace(/\*\*|`/g, "")
    .trim();

type Checked = Pick<CriterionEvidence, "proof"> & Partial<CriterionEvidence>;

/**
 * What iStack's own check of it did and what came out, then each picture it took. The change's code ran in
 * the same place, and check-pictures.ts can't tell a picture that code put there, so the words say so.
 */
const ownCheck = ({ checked, pictures = [] }: Checked) => [
  ...(checked ? [{ text: `iStack tried it on this version. ${checked}` }] : []),
  ...pictures.map((picture, at) => ({
    ...{
      text: `Picture ${at + 1} of ${pictures.length} from that try, where the change ran too and could have altered it:`,
      picture,
    },
  })),
];

/** How one part of the definition of done was checked and what came out, a line for each. */
export function results(
  { proof, claim, review, ...own }: Checked,
  state: State,
): NonNullable<DoneRow["results"]> {
  const said = claim ? claimWords(claim) : "";
  const lines: { text: string; picture?: string }[] = [
    ...ownCheck({ proof, ...own }),
    ...proof.map((one) => ({ text: cameOut(one), ...(one.picture && { picture: one.picture }) })),
    ...(said ? [{ text: `Its pull request says: ${said}` }] : []),
    ...(review ? [{ text: `The reviewer says: ${review}` }] : []),
  ];
  return lines.map((line) => ({ ...line, text: plainText(state, line.text) }));
}
