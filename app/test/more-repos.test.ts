// The settings say how another repo is added, in each look: by a line in the settings file, which only the user writes.
import { expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { IDS } from "../src/window/view.ts";

const LINE =
  "To add another repo, write repo.<owner>/<name>=on, with its name as on GitHub, on a line of its own in ~/.istack/settings.";

it.each(LOOKS)("in %s, what to write and where", (look) => {
  const { names } = lookViews(look);
  expect(names && drawView(names).by(IDS.moreRepos).map(words)).toEqual([LINE]);
});
