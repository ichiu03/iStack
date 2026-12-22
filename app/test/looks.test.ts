// What each look says, from its markup alone; how it looks is for the e2e tests.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { looks } from "../src/looks/index.ts";
import type { VNode } from "../src/window/h.ts";

const words = (node: VNode | string): string =>
  typeof node === "string" ? node : node.children.map(words).join(" ");

/** What a look says of tickets that aren't there. */
const NONE = /no tickets|no orders|nothing|nobody|all caught up/i;

describe.each(LOOKS)("%s", (look) => {
  const says = (name: string) => {
    const view = lookViews(look)[name];
    if (!view) throw new Error(`no view "${name}"`);
    return { text: words(looks[look].render(view, () => {})), status: view.status?.text ?? "" };
  };

  it.each(["connecting", "firstCheck", "stuck"])(
    "says the engine's status, not that there are no tickets (%s)",
    (name) => {
      const { text, status } = says(name);
      expect(text).toContain(status);
      expect(text).not.toMatch(NONE);
    },
  );

  it("says there are no tickets once the engine has said so", () => {
    expect(says("empty").text).toMatch(NONE);
  });
});
