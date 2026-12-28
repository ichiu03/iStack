// The repository on show, always in sight, the same in every look but for its class and icon. With only one,
// a button to its page on GitHub. With more, a button to the list of them, which says what waits in each.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type RepoRow, type RepoSwitch, type View } from "../window/view.ts";

export function repoName({ repo, repos }: View, act: Act, look: string, icon?: Child): Child {
  if (!repo) return null;
  if (repos) return switcher(repo, repos, act);
  const says = `${repo}, open on GitHub`; // whole, however much of it there is room for
  return h(
    "button",
    {
      ...{ key: "repo", type: "button", class: look, "data-testid": IDS.repo },
      ...{ "aria-label": says, title: says, onclick: () => act({ do: "openRepo" }) },
    },
    h("span", null, repo),
    icon,
  );
}

const LIST = "repo-list";

function switcher(repo: string, { open, elsewhere, rows }: RepoSwitch, act: Act): VNode {
  const signs = [elsewhere?.alfred, elsewhere?.count].filter((one) => typeof one === "string");
  const says = [`${repo}, choose a repo`, ...signs].join(". ");
  const at = repo.indexOf("/") + 1;
  return h(
    "div",
    { key: "repos", class: "repo-switch" },
    h(
      "button",
      {
        ...{ type: "button", class: "repo-button repo-shown", "data-testid": IDS.repo },
        ...{ "aria-label": says, title: says, "aria-expanded": String(open) },
        ...{ "aria-controls": open ? LIST : null, onclick: () => act({ do: "listRepos" }) },
      },
      // Where there is no room for all of it the owner's name goes first: that may be the same for each.
      h(
        "span",
        { class: "repo-whole" },
        h(
          "span",
          { class: "repo-fits" },
          h("span", { class: "repo-part" }, repo.slice(0, at)),
          h("span", { class: "repo-part" }, repo.slice(at)),
        ),
      ),
      signs.length > 0 &&
        h(
          "span",
          { class: "repo-elsewhere", "data-testid": IDS.repoElsewhere },
          signs.map((sign) => h("span", { key: sign, class: "repo-part" }, sign)),
        ),
    ),
    open && list(repo, rows, act),
  );
}

const list = (repo: string, rows: RepoRow[], act: Act): VNode =>
  h(
    "div",
    {
      ...{ id: LIST, class: LIST, "data-testid": IDS.repoList },
      ...{ role: "group", "aria-label": "Your repos", onkeydown: move },
    },
    rows.map((row) => pick(row, act)),
    h(
      "button",
      {
        ...{
          key: "open",
          type: "button",
          class: "repo-button repo-entry repo-open",
          "data-testid": IDS.repoOpen,
        },
        onclick: () => act({ do: "openRepo" }),
      },
      `Open ${repo} on GitHub`,
    ),
  );

const pick = ({ repo, shown, says, wrong, canPick }: RepoRow, act: Act): VNode =>
  h(
    "button",
    {
      ...{
        key: repo,
        type: "button",
        class: "repo-button repo-entry repo-pick",
        "data-testid": IDS.repoPick,
      },
      ...{ "data-id": repo, "aria-current": shown ? "true" : null, disabled: !canPick },
      onclick: () => act({ do: "showRepo", repo }),
    },
    h("span", { class: "repo-named" }, repo),
    shown && h("span", { class: "repo-now" }, "You are here"),
    h("span", { class: "repo-says" }, says),
    wrong && h("span", { class: "repo-wrong" }, `Something is wrong: ${wrong}`),
  );

const STEP: Record<string, 1 | -1> = { ArrowDown: 1, ArrowUp: -1 };

/** The arrows go from one entry to the next, and round. */
function move(event: KeyboardEvent): void {
  const step = STEP[event.key];
  if (!step) return;
  event.preventDefault(); // else what lies under the list scrolls
  const entries = (event.currentTarget as Element).querySelectorAll<HTMLElement>(
    "button:not(:disabled)",
  );
  const at = [...entries].indexOf(event.target as HTMLElement);
  entries[(at + step + entries.length) % entries.length]?.focus();
}
