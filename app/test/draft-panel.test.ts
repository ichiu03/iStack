// Alfred's drafts and what he says of them scroll as one in his panel, over buttons that stay.
import { expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView } from "../../test-support/markup.ts";
import type { VNode } from "../src/window/h.ts";
import { IDS } from "../src/window/view.ts";

const holds = (node: VNode, part: VNode): boolean =>
  node === part || node.children.some((one) => typeof one !== "string" && holds(one, part));

it.each(LOOKS)("%s keeps his words and the drafts in one scroller, without File it", (look) => {
  const view = lookViews(look).drafted;
  if (!view) throw new Error("no view with drafts");
  const { all, by } = drawView(view);
  const parts = [...by(IDS.message), ...by(IDS.draft)];
  expect(by(IDS.message).length * by(IDS.draft).length).toBeGreaterThan(0);
  const [file] = by(IDS.file);
  if (!file) throw new Error("no File it");
  const around = all.filter((node) => parts.every((part) => holds(node, part)));
  expect(around.at(-1) && holds(around.at(-1) as VNode, file)).toBe(false);
});
