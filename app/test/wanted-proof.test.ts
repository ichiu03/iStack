// The proof the user wants to see: every look shows it on the ticket and on Alfred's drafts, in a part of
// its own, and nothing of it when the ticket doesn't say.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { withDraft, withTicket } from "../../test-support/brief-views.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { IDS } from "../src/window/view.ts";

const VIDEO = "A video of the list as one is deleted.";

describe.each(LOOKS)("%s", (look) => {
  it.each([
    ["ticket", withTicket, IDS.ticket],
    ["draft", withDraft, IDS.draft],
  ] as const)("shows it on a %s that says it, and only there", (_where, shown, id) => {
    const plain = lookViews(look).waiting;
    if (!plain) throw new Error("no such view");
    const drawn = (more: { proof_wanted?: string }) => {
      const { by } = drawView(shown(plain, more));
      return { all: words(by(id)[0] ?? ""), wanted: by(IDS.wanted).map(words) };
    };
    const said = drawn({ proof_wanted: VIDEO });
    expect(said.wanted).toEqual([VIDEO]);
    expect(said.all).toContain("Proof you want");
    const silent = drawn({});
    expect(silent.wanted).toEqual([]);
    expect(silent.all).not.toContain("Proof you want");
  });
});
