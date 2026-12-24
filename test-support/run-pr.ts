// A run's pull request as GitHub shows it (`gh pr view`): at the newest commit of the branch pushed.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

/** The last PR in `prsFile` (fakeRunGh), whose branch is in the repository at `origin`. */
export async function runPrView(prsFile: string, origin: string, state = "OPEN"): Promise<string> {
  const prs = Object.entries(JSON.parse(await readFile(prsFile, "utf8")) as Record<string, number>);
  const [headRefName = "", number] = prs.at(-1) ?? [];
  const head = ["-C", origin, "rev-parse", headRefName];
  return JSON.stringify({
    ...{ state, number, headRefName, baseRefName: "main", title: "Its page", body: "The page." },
    headRefOid: execFileSync("git", head, { encoding: "utf8" }).trim(),
    mergeable: "MERGEABLE",
  });
}
