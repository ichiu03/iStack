// Which repo a request to the engine is about: a read names it as `?repo=`, a write as `repo` in its body, and
// one that names none is about iStack's own, as it always was. What the server then works with is that repo's
// own set (repo-work.ts). See docs/architecture.md, "More than one repo".
import type { ReposView, RepoView } from "./api.ts";
import { inStore, Refusal, type TicketStore } from "./conductor/store.ts";
import type { OtherRepo, OtherRepos } from "./other-repos.ts";
import { sameRepo } from "./repos.ts";
import type { EngineOptions } from "./server.ts";

/** What the server asks of the repos beside iStack's own. */
export type Others = Pick<OtherRepos, "named" | "all" | "whyOff" | "poll" | "said">;

/** Whether these options are for another repo than iStack's own. */
export const isAnother = ({ own, repo }: EngineOptions): boolean =>
  own !== undefined && !sameRepo(own, repo);

/**
 * iStack's own repo and each other one with a ticket, whichever of them the options are for: one whose line can't be
 * read since the engine started has no set, though its tickets, and autopilot there, are as they were.
 */
export const everyRepo = (store: TicketStore, { own, repo }: EngineOptions): string[] => [
  ...new Set([own ?? repo, ...store.tickets().map((one) => one.repo)]),
];

/** The other repo of that name, one that was turned on just now too. */
async function find(others: Others | undefined, named: string): Promise<OtherRepo | undefined> {
  const known = others?.named(named);
  if (known) return known;
  await others?.poll();
  return others?.named(named);
}

/** The name a request says, or null for none. */
function nameIn(inUrl: string | null, inBody: unknown): string | null {
  if (inBody !== undefined && typeof inBody !== "string")
    throw new Refusal(400, "repo must be owner/name and number an issue number");
  if (inUrl !== null && inBody !== undefined && !sameRepo(inUrl, inBody))
    throw new Refusal(400, `the request names two repos, ${inUrl} and ${inBody}`);
  return inBody ?? inUrl;
}

/** The options for the repo a request names; refuses one that iStack isn't on. */
export async function forNamed(
  options: EngineOptions,
  { inUrl, inBody }: { inUrl: string | null; inBody: unknown },
): Promise<EngineOptions> {
  const named = nameIn(inUrl, inBody);
  const { repo: own, others } = options;
  if (named === null || sameRepo(named, own)) return options;
  const other = await find(others, named);
  if (!other) {
    const on = (others?.all() ?? []).flatMap((one) => (one.on ? [one.work.repo] : []));
    throw new Refusal(400, `this engine works on ${[own, ...on].join(" and ")}, not ${named}`);
  }
  const { repo, alfred, problems, rough, autopilot, tries, noRun: holds } = other.work;
  const off = await others?.whyOff(repo);
  if (off) throw new Refusal(409, off);
  return { ...options, repo, own, alfred, problems, rough, autopilot, tries, holds };
}

/** Every repo there is a set for, with what waits for the user there (`waiting` counts that for one). */
export async function reposView(
  options: EngineOptions,
  waiting: (options: EngineOptions) => Promise<number>,
): Promise<ReposView> {
  const { own = options.repo, others, ticketsFile } = options;
  const running = inStore(ticketsFile, (store) =>
    store.tickets().filter(({ state }) => state === "running"),
  );
  const view = async (repo: string, on: boolean, wrong: string | null): Promise<RepoView> => ({
    ...{ repo, own: repo === own, on, wrong },
    waiting: on ? await waiting({ ...options, repo }) : 0,
    running: running.filter((one) => one.repo === repo).length,
  });
  const beside = (others?.all() ?? []).map((one) => view(one.work.repo, one.on, one.wrong));
  const repos = await Promise.all([view(own, true, null), ...beside]);
  return { repos, problem: others?.said || null };
}
