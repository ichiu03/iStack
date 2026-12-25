// The final check's own findings, by the kind of mistake each names: one it proved on two tickets is as good as
// one the user corrected twice, so it is offered as a check too (mistakes.ts). A kind is a slug the checker
// writes, and it is told those named before, so that the same kind gets the same name. See
// docs/architecture.md, "Corrections".
import type { TicketKey } from "../api.ts";
import type { TicketStore } from "../conductor/store.ts";
import { isDodge } from "../review/dodges.ts";
import type { Finding, ReviewResult } from "../review/result.ts";
import { PROOF_ASKED } from "../review/shown-files.ts";
import type { Correction } from "./correction-rows.ts";

/** The engine's own, which name no mistake in the code, and a red CI's, which a check caught already. */
const NO_KIND: ReadonlySet<string> = new Set([PROOF_ASKED, "ci-failure", "prompt-injection"]);

const isMistake = ({ severity, category }: Finding) =>
  (severity === "blocker" || severity === "major") &&
  !NO_KIND.has(category) &&
  !isDodge({ category });

/** A mistake that sent a ticket back, and when. */
export interface Found extends Finding {
  number: number;
  at: string;
}

/**
 * Whether what a review found is proven: it ran the change, and the builder didn't dispute it. One that loses
 * its dispute is found again by the review after, which counts by itself.
 */
function isProven(store: TicketStore, key: TicketKey, result: ReviewResult): boolean {
  const said = JSON.stringify(result);
  const disputed = store.disputes(key.repo, key.number);
  return (
    result.ran !== undefined && !disputed.some(({ review }) => JSON.stringify(review) === said)
  );
}

/** What sent the repo's tickets back for a proven mistake in the code, oldest first. */
const found = (store: TicketStore, repo: string): Found[] =>
  store
    .sentBack(repo, null, "9999")
    .filter(({ number, result }) => isProven(store, { repo, number }, result))
    .flatMap(({ number, at, result }) =>
      result.findings.filter(isMistake).map((one) => ({ ...one, number, at })),
    );

/** The most kinds a checker is told of. */
const MOST_KINDS = 40;

/** The kinds found so far, the newest last. */
export const kindsFound = (store: TicketStore, repo: string): string[] =>
  [
    ...new Set(
      found(store, repo)
        .map(({ category }) => category)
        .reverse(),
    ),
  ]
    .slice(0, MOST_KINDS)
    .reverse();

/**
 * The first kind found on two tickets that the user wasn't asked about, with its first case and its last. One that
 * `asCorrection` has no words for that anyone may read is no case.
 */
export function foundTwice(
  store: TicketStore,
  repo: string,
  asCorrection: (one: Found) => Correction | null,
): { kind: string; cases: [Correction, Correction] } | null {
  const asked = new Set(store.kindsAsked(repo));
  const all = Map.groupBy(found(store, repo), ({ category }) => category);
  for (const [kind, of] of all) {
    if (asked.has(kind)) continue;
    const fit = of.flatMap((one) => asCorrection(one) ?? []);
    const [first, last] = [fit[0], fit.findLast(({ ticket }) => ticket !== fit[0]?.ticket)];
    if (first && last) return { kind, cases: [first, last] };
  }
  return null;
}
