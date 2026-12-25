// What in a run's results makes its comparison of two arms inconclusive: an attempt the harness
// failed, or a retry the run's cap refused to one arm only. Either way one arm was judged on less
// than the other, so whatever the numbers say isn't about the arms.
import {
  type Arm,
  type AttemptKey,
  bigCases,
  keyOf,
  type ResultLine,
  type SkipResult,
} from "./results.ts";

const nameOf = ({ case: id, arm, repeat, attempt }: AttemptKey) =>
  `${id}, ${arm}, repeat ${repeat}, attempt ${attempt}`;

/** The harness's failure a line records, in words; null for any other line. */
function failure(line: ResultLine): string | null {
  if (line.kind === "error") return line.reason;
  return line.kind === "attempt" ? (line.harness_error ?? null) : null;
}

/** The latest line about each attempt that says whether it ran: a later run of it settles it. */
function latest(lines: ResultLine[]): ResultLine[] {
  const ran = lines.filter((line) => line.kind !== "review");
  return [...new Map(ran.map((line) => [keyOf(line), line])).values()];
}

/** Why these two arms can't be compared on these results, one line each; none when they can. */
export function comparisonGaps(lines: ResultLine[], arms: [Arm, Arm]): string[] {
  const about = latest(lines).filter(({ arm }) => arms.includes(arm));
  const failed = about.flatMap((line) => {
    const why = failure(line);
    return why ? [`The harness failed ${nameOf(line)}: ${why}`] : [];
  });
  // Only the run's cap: the ticket's own caps are the same for both arms, so running out of them
  // is the arm's result.
  const refused = about.filter(
    (line): line is SkipResult => line.kind === "skip" && line.cause === "run-cap",
  );
  const repeats = Map.groupBy(refused, (line) => JSON.stringify([line.case, line.repeat]));
  const oneSided = [...repeats.values()]
    .filter((skips) => new Set(skips.map(({ arm }) => arm)).size === 1)
    .flatMap((skips) => skips)
    .map((line) => `Only ${line.arm} was refused a retry (${nameOf(line)}): ${line.reason}`);
  return [...failed, ...oneSided];
}

/** The gaps as the report takes them: the big tickets' apart, as their comparison is. */
export function reportGaps(lines: ResultLine[], arms: [Arm, Arm]) {
  const big = bigCases(lines);
  return {
    gaps: comparisonGaps(
      lines.filter((line) => !big.has(line.case)),
      arms,
    ),
    bigGaps: comparisonGaps(
      lines.filter((line) => big.has(line.case)),
      arms,
    ),
  };
}
