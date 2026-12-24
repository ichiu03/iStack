// The page of a finished ticket's pull request: the done check's evidence with what the user can see
// of it. While the ticket is ready, the page is kept in a file beside the ticket store, because
// GitHub deletes a run's pictures after a while: once the ticket has shipped, how each part was
// checked and what came out still shows, with the pictures that prove a part.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EvidencePage } from "../api.ts";
import type { Gh } from "../gh.ts";
import { lockWords } from "./lock.ts";
import { provenPictures } from "./pictures.ts";
import { confirm, readToSee } from "./see.ts";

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
const pageFile = ({ ticketsFile, repo, pr }: PageRequest) =>
  join(dirname(ticketsFile), "proofs", repo, `pr-${pr}.json`);

async function readKept(file: string): Promise<EvidencePage | null> {
  const text = await readFile(file, "utf8").catch(() => null);
  try {
    return text === null ? null : (JSON.parse(text) as EvidencePage);
  } catch {
    return null; // half of one: it is read again from GitHub
  }
}

/** Swapped in whole. A page that can't be kept is still shown. */
async function keep(file: string, page: EvidencePage): Promise<void> {
  const next = `${file}.${process.pid}`;
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(next, JSON.stringify(page), { mode: 0o600 });
    await rename(next, file);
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

/** A kept page, with what pressing the button means as it is today. */
const today = (kept: EvidencePage): EvidencePage => ({
  ...kept,
  ...(kept.see && { see: { ...kept.see, risk: kept.see.risk && lockWords() } }),
});

/** The page from GitHub; for a shipped ticket, the kept one when GitHub fails or says less now. */
export async function finishedPage(request: PageRequest): Promise<EvidencePage> {
  const { gh, repo, pr, shipped, read } = request;
  const file = pageFile(request);
  const kept = await readKept(file);
  try {
    const [page, see] = await Promise.all([read(), readToSee(gh, repo, pr, lockWords())]);
    if (shipped && kept && saysMore(kept, page)) return today(kept);
    const whole = { ...(await withPictures(gh, page, kept)), see: confirm(see, page) };
    await keep(file, whole);
    return whole;
  } catch (error) {
    if (shipped && kept) return today(kept);
    throw error;
  }
}
