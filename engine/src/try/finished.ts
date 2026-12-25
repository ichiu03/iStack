// The page of a finished ticket's pull request: the done check's evidence with what the user can see
// of it. While the ticket is ready, the page is kept in a file beside the ticket store, because
// GitHub deletes a run's pictures after a while: once the ticket has shipped, how each part was
// checked and what came out still shows, with the pictures that prove a part and those the fresh agent
// took (kept-pictures.ts).
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EvidencePage } from "../api.ts";
import type { Gh } from "../gh.ts";
import { picturesOf, proofsFolder, swapIn } from "./kept-pictures.ts";
import { lockWords } from "./lock.ts";
import { provenPictures } from "./pictures.ts";
import { confirm, readToSee, unread } from "./see.ts";
import { isIstack, saysWeb } from "./web-app.ts";

export interface PageRequest {
  /** The ticket store, which the pages are kept beside. */
  ticketsFile: string;
  gh: Gh;
  repo: string;
  pr: number;
  /** Its ticket has shipped. */
  shipped: boolean;
  /** Reads its evidence from GitHub. */
  read: () => Promise<EvidencePage>;
}

/** `proofs/<owner>/<name>/pr-<n>.json`; the repo is the registry's, checked when that was read. */
const pageFile = (request: PageRequest) =>
  join(proofsFolder(request), request.repo, `pr-${request.pr}.json`);

async function readKept(file: string): Promise<EvidencePage | null> {
  const text = await readFile(file, "utf8").catch(() => null);
  try {
    return text === null ? null : (JSON.parse(text) as EvidencePage);
  } catch {
    return null; // half of one: it is read again from GitHub
  }
}

/** A page that can't be kept is still shown. */
async function keep(file: string, page: EvidencePage): Promise<void> {
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await swapIn(file, JSON.stringify(page));
  } catch (error) {
    console.error(`istack engine: ${file} not kept: ${(error as Error).message}`);
  }
}

const proven = ({ criteria }: EvidencePage) =>
  criteria.filter((one) => one.status === "proven").length;

/** Whether the kept page says more of the same commit than GitHub does now. */
const saysMore = (kept: EvidencePage, now: EvidencePage) =>
  kept.pr.head === now.pr.head && proven(kept) > proven(now);

const shots = ({ criteria }: EvidencePage) =>
  criteria.flatMap((one) => one.proof).filter((proof) => proof.kind === "screenshot" && proof.ok);

/**
 * `page` with each picture that proves a part: as it was kept for the same commit, else from the CI
 * run its link names. Without one its line still says what GitHub took.
 */
async function withPictures(gh: Gh, page: EvidencePage, kept: EvidencePage | null) {
  const same = kept?.pr.head === page.pr.head ? shots(kept) : [];
  const had = new Map(same.flatMap(({ name, picture }) => (picture ? [[name, picture]] : [])));
  const wanted = shots(page).filter(({ name }) => !had.has(name));
  const run = Number(/\/actions\/runs\/(\d+)\//.exec(wanted[0]?.link ?? "")?.[1]);
  const names = [...new Set(wanted.map(({ name }) => name))];
  const none = new Map<string, string>();
  const got = run ? await provenPictures(gh, page.repo, run, names).catch(() => none) : none;
  for (const shot of shots(page)) shot.picture = had.get(shot.name) ?? got.get(shot.name);
  return page;
}

const wordsFor = (web = false) => lockWords(process.platform, web);

/** What there is to see of it, by what kind of app its repo is. */
async function seen({ gh, repo, pr }: PageRequest) {
  try {
    const web = !(await isIstack(gh, repo));
    const opens = !web || (await saysWeb(gh, repo, pr));
    return await readToSee(gh, repo, pr, opens ? wordsFor(web) : null, web);
  } catch (error) {
    return unread(pr, error as Error);
  }
}

/** A kept page, with what pressing the button means as it is today. */
const today = (kept: EvidencePage): EvidencePage => ({
  ...kept,
  ...(kept.see && { see: { ...kept.see, risk: kept.see.risk && wordsFor(kept.see.web) } }),
});

/** `page` with what the fresh agent pictured of each line it says it checked, kept apart from it. */
async function withChecks(request: PageRequest, page: EvidencePage): Promise<EvidencePage> {
  const seen = await picturesOf(request, page.pr.head);
  const criteria = page.criteria.map((one) => {
    const pictures = one.checked === undefined ? undefined : seen.get(one.id);
    return { ...one, ...(pictures && { pictures }) };
  });
  return { ...page, criteria };
}

/** The page of a finished ticket: what GitHub bears out, and what the fresh agent saw. */
export const finishedPage = async (request: PageRequest): Promise<EvidencePage> =>
  withChecks(request, await pageOf(request));

/** The page from GitHub; for a shipped ticket, the kept one when GitHub fails or says less now. */
async function pageOf(request: PageRequest): Promise<EvidencePage> {
  const { gh, shipped, read } = request;
  const file = pageFile(request);
  const kept = await readKept(file);
  try {
    const [page, see] = await Promise.all([read(), seen(request)]);
    if (shipped && kept && saysMore(kept, page)) return today(kept);
    const whole = { ...(await withPictures(gh, page, kept)), see: confirm(see, page) };
    await keep(file, whole);
    return whole;
  } catch (error) {
    if (shipped && kept) return today(kept);
    throw error;
  }
}
