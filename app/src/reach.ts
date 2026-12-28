// What the engine's answers let the window reach: pages on GitHub, which open in the user's browser, and
// the logs of runs. Kept in the main process and apart for each repo, so that a pull request's number opens
// it in the repo whose board or report has it, and only pages of those repos open at all.
import type { Board, CatchUp } from "../../engine/src/api.ts";
import { filesLinks, isRepoPage, pullLinks, reportLinks, runsLinks } from "./evidence-links.ts";
import { isIssueUrl } from "./issue-link.ts";
import { logPaths } from "./run-log.ts";
import type { Which } from "./which.ts";

/** One repo's, from the last board and the last report of what the user missed that the window was given. */
interface Of {
  repo: string;
  pages: Set<string>;
  report: CatchUp | null;
}

export class Reach {
  readonly #of = new Map<Which, Of>();
  /** By ticket, whichever its repo: they stay readable once a run ends, as that is when its log says why. */
  logs = new Map<string, string>();

  #at(which: Which): Of {
    const known = this.#of.get(which) ?? { repo: "", pages: new Set(), report: null };
    this.#of.set(which, known);
    return known;
  }

  /** The window was given this board of that repo. */
  board(which: Which, board: Board): void {
    const pages = new Set([...pullLinks(board), ...filesLinks(board), ...runsLinks(board)]);
    Object.assign(this.#at(which), { repo: board.repo, pages });
    this.logs = logPaths(board, this.logs);
  }

  report(which: Which, report: CatchUp | null): void {
    this.#at(which).report = report;
  }

  /** Whether the window may open that page in the user's browser. */
  opens(url: string): boolean {
    return [...this.#of.values()].some(
      ({ repo, pages, report }) =>
        isRepoPage(url, repo) ||
        (isIssueUrl(url) && url.startsWith(`https://github.com/${repo}/`)) ||
        pages.has(url) ||
        reportLinks(repo, report).includes(url),
    );
  }
}
