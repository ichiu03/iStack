// The links an evidence page may open in the user's browser: only those the engine built for that
// page, and only if each is one of this repo's GitHub pages that the engine builds (a PR, an issue,
// a CI run, job, step or artifact, a file at a commit). The main process keeps the last page's
// links and opens nothing else, so neither PR text nor the window can add a link.
import type { EvidencePage } from "../../engine/src/api.ts";

const PAGE =
  /^(?:issues\/[1-9][0-9]*|pull\/[1-9][0-9]*(?:#issuecomment-[1-9][0-9]*)?|actions\/runs\/[1-9][0-9]*(?:\/job\/[1-9][0-9]*(?:#step:[1-9][0-9]*:1)?|\/artifacts\/[1-9][0-9]*)?|blob\/[0-9a-f]{40}(?:\/[A-Za-z0-9%._~-]+)+)$/;

/** `url` is a page of `repo` on GitHub of a kind the engine builds, written exactly as it builds it. */
export function isRepoLink(url: string, repo: string): boolean {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) return false;
  const site = `https://github.com/${repo}/`;
  if (!url.startsWith(site)) return false;
  const rest = url.slice(site.length);
  if (!PAGE.test(rest)) return false;
  // The URL parser must read it back unchanged, which also refuses dot segments, encoded or not.
  return URL.canParse(url) && new URL(url).href === url;
}

/** Every link on the page that passes `isRepoLink`. */
export function pageLinks(page: EvidencePage): string[] {
  const all = [
    page.pr.link,
    page.ticket?.link,
    page.ci.link,
    page.guard.link,
    page.proofComment.link,
    ...page.criteria.flatMap((c) => c.proof.map((p) => p.link)),
  ];
  return all.filter((link): link is string => !!link && isRepoLink(link, page.repo));
}
