// The header's part on the repos: which one is on show, what waits in the others, and the list to pick from.
// Words only; what a press does is in repos.ts.
import type { AlfredPhase, ReposView, RepoView } from "../../../engine/src/api.ts";
import type { RepoRow, RepoSwitch, View } from "./view.ts";

/** Where Alfred is in a repo that isn't on show; null when he has nothing going on there. */
export type AlfredThere = "busy" | "waits" | null;

const THERE: Partial<Record<AlfredPhase, AlfredThere>> = {
  ...{ thinking: "busy", filing: "busy" },
  ...{ asking: "waits", drafted: "waits", failed: "waits" },
};
export const alfredThere = (phase: AlfredPhase): AlfredThere => THERE[phase] ?? null;

/** What the header is made from. */
export interface Repos {
  /** What the engine last said of them. */
  read: ReposView;
  /** The one on show, by its name; its row stays there while it is on show, whatever the engine says. */
  shown: string;
  alfred: Map<string, AlfredThere>;
  open: boolean;
}

/** Repos' names are the same in any case, as on GitHub. */
export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "second" of "octo/second", which is enough to tell it by beside its whole name in the list. */
const short = (repo: string) => repo.slice(repo.indexOf("/") + 1);

const waits = (count: number) => `${count} wait${count === 1 ? "s" : ""}`;

/** What Alfred is at there, for its row. */
const ALFRED = { busy: ["Alfred is at work"], waits: ["Alfred waits for you"] };

/** What is wrong with it. The engine takes nothing for another repo while it can't read the settings that turn them on. */
const wrongWith = (one: RepoView, { problem }: ReposView) =>
  one.wrong ?? (one.own ? null : problem);

function rowOf(one: RepoView, { read, shown, alfred }: Repos): RepoRow {
  const on = sameName(one.repo, shown);
  const { running, waiting } = one;
  const there = alfred.get(one.repo);
  const says = [
    ...(waiting ? [`${waits(waiting)} for you`] : []),
    ...(there ? ALFRED[there] : []),
    ...(running ? [`${running} agent${running === 1 ? "" : "s"} at work`] : []),
  ];
  if (!waiting && there !== "waits") says.unshift("Nothing waits for you");
  const shut = !one.own && read.problem !== null;
  return {
    ...{ repo: one.repo, shown: on, says: says.join(", ") },
    ...{ wrong: wrongWith(one, read), canPick: on || !shut },
  };
}

/** What goes on in the repos that aren't on show, short enough for the header; null for nothing. */
function elsewhere(rest: RepoView[], { read, alfred }: Repos): RepoSwitch["elsewhere"] {
  const waiting = rest.reduce((sum, one) => sum + one.waiting, 0);
  const wrong = rest.filter((one) => wrongWith(one, read) !== null);
  const talk = (["waits", "busy"] as const)
    .map((at) => rest.find((one) => alfred.get(one.repo) === at))
    .find((one) => one);
  const counts = [...(waiting ? [waits(waiting)] : []), ...(wrong.length ? ["trouble"] : [])];
  const [first = "", ...more] = `${counts.join(", ")} elsewhere`;
  if (!talk && !counts.length) return null;
  const doing = talk && alfred.get(talk.repo) === "busy" ? "is busy" : "waits";
  return {
    alfred: talk ? `Alfred ${doing} in ${short(talk.repo)}` : null,
    count: counts.length ? `${first.toUpperCase()}${more.join("")}` : null,
  };
}

/** Null with iStack's own as the only one: the header has its name then, as it always had. */
export function repoSwitch(repos: Repos): RepoSwitch | null {
  const { read, shown, open } = repos;
  const all = read.repos.filter((one) => one.on || sameName(one.repo, shown));
  if (all.length < 2) return null;
  const rest = all.filter((one) => !sameName(one.repo, shown));
  return { open, elsewhere: elsewhere(rest, repos), rows: all.map((one) => rowOf(one, repos)) };
}

/** The view with the other repos in it, and with whose each part is where the user could take it for another's. */
export function withRepos(view: View, repos: Repos): View {
  const picks = repoSwitch(repos);
  if (!picks) return view;
  const repo = view.repo ?? repos.shown;
  const yours = view.results.approvals ? ` What you approved is about ${repo} alone.` : "";
  const only = `Only autopilot, the cloud and “Check GitHub now” are about ${repo} alone.`;
  return {
    ...view,
    ...{ repo, repos: picks },
    alfred: { ...view.alfred, about: `About ${repo}` },
    results: { ...view.results, of: `The numbers are for all your repos.${yours}` },
    settings: { ...view.settings, of: `These hold for all your repos. ${only}` },
  };
}
