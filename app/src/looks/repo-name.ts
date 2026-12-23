// The repository iStack works on: a button to its page on GitHub, the same in every look but for its
// class and icon.
import { type Child, h } from "../window/h.ts";
import { type Act, IDS, type View } from "../window/view.ts";

export function repoName({ repo }: View, act: Act, look: string, icon?: Child): Child {
  if (!repo) return null;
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
