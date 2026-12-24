// What GitHub's required checks said of a commit, read with gh, and what the failed ones printed. The rule
// they are judged by is the test-change guard's too (ci/broke-main.ts). See docs/architecture.md, "When
// main breaks".
import type { Get } from "../../../ci/broke-main.ts";
import type { Gh } from "../gh.ts";
import { withOutput } from "../review/ci-log.ts";
import { plain } from "../review/plain.ts";
import type { CiJob } from "../review/port.ts";

/** Reads the repo in GitHub's API with gh, with the names it gives things made plain: `why` quotes them. */
export const reader =
  (gh: Gh, repo: string): Get =>
  async (path) =>
    JSON.parse(await gh(["api", `repos/${repo}/${path}`]), (key, value) =>
      key === "name" && typeof value === "string" ? plain(value) : value,
    );

/** What the failed checks printed, made safe to quote, for whoever does the work again. */
export async function whatBroke(gh: Gh, repo: string, failed: CiJob[]): Promise<string> {
  const ci = { state: "red" as const, runId: null, conclusion: "failure", jobs: failed };
  const { jobs } = await withOutput(gh, repo, ci);
  return jobs
    .map(({ name, steps, output, noOutput }) => {
      const step = steps?.find((one) => one.conclusion === "failure");
      const at = step ? `, at "${plain(step.name, 80)}"` : "";
      const said = output ?? `(its log couldn't be read: ${noOutput ?? "GitHub gave none"})`;
      return `The check "${plain(name, 80)}" failed${at}:\n${said}`;
    })
    .join("\n\n");
}
