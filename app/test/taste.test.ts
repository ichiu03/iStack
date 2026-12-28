// The questions of taste on finished work, in every look: its agent's own words, the answer that stands,
// a button for each of the others, and what became of the one the user picked.
import { describe, expect, it } from "vitest";
import { LOOKS, type TasteView, type TicketState } from "../../engine/src/api.ts";
import { words } from "../../test-support/markup.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const start = { state: "undo", at: "2026-12-24T12:00:06Z", why: null };
const run = { attempt: { started_at: "2026-12-24T11:59:30Z", usd: 0.1, model: "m" }, log_tail: [] };
const picked = (went: TasteView["went"]) => ({ picked: 1, went });

function drawn(
  look: (typeof LOOKS)[number],
  state: TicketState,
  one: Partial<TasteView>,
  more: object = {},
) {
  const taste = [{ ...TASTE, attempt: 2, place: 0, current: 0, by: "Molly", ...one }];
  const at = drawnTicket(look, NOW, state, { taste, pr: 5, category: "ready", ...more });
  const picks = at.by(IDS.tastePick);
  const able = picks.filter((node) => !node.props.disabled).map(words);
  return { ...at, picks, able, note: at.text(IDS.tasteNote).join() };
}

describe.each(LOOKS)("a question of taste, in %s", (look) => {
  it("shows on finished work as its agent's own words, with a button for each other answer", () => {
    const { by, text, picks, press, note } = drawn(look, "in_review", {});
    const all = words(by(IDS.taste)[0] ?? "");
    expect(all).toContain("A question of taste, in Molly's own words");
    expect(all).toContain(TASTE.question);
    expect(text(IDS.tasteSays)[0]).toMatch(/^Nothing waits for you here\. Pick another answer/);
    expect(text(IDS.tasteNow)).toEqual(["BlueMolly's pick"]);
    expect(picks.map(words)).toEqual(["Green", "Red"]);
    expect(press(picks[1])).toEqual([{ do: "pickTaste", option: "2-0-2" }]);
    expect(note).toBe("");
  });

  it("says so when the user was asked it, and that merging the work keeps the answer it has", () => {
    const { text, able } = drawn(look, "in_review", { asked: true });
    expect(text(IDS.tasteSays)[0]).toMatch(/^You were asked this\. Merge its pull request to keep/);
    expect(able).toEqual(["Green", "Red"]);
  });

  it("says that a pick is on its way, takes another while it waits, and none while it is made", () => {
    const more = { category: "working" };
    const waits = drawn(look, "approved", picked("queued"), { ...more, start });
    expect(waits.text(IDS.tasteNext)).toEqual(["GreenYour pick, next"]);
    expect(waits.able).toEqual(["Red"]);
    expect(waits.text(IDS.note)).toEqual(["Your pick is kept. The change starts in 6 seconds."]);
    expect(waits.note).toBe('You picked "Green". It isn\'t made yet.');
    const now = drawn(look, "running", picked("queued"), { ...more, run });
    expect([now.able, now.note]).toEqual([[], 'You picked "Green". Its agent is on it.']);
    expect(now.text(IDS.because)).toEqual([
      "Its work is done. The same agent is changing it to the answer you picked.",
    ]);
  });

  it("marks an answer the user picked as theirs once it is made, and says when it wasn't", () => {
    expect(drawn(look, "in_review", { current: 1 }).text(IDS.tasteNow)).toEqual(["GreenYour pick"]);
    const missed = drawn(look, "in_review", picked("missed"));
    expect(missed.note).toContain("it couldn't be made, so nothing changed. Pick again, or");
    expect(missed.able).toEqual(["Green", "Red"]);
  });

  it("on shipped work leads to a new ticket", () => {
    const shipped = { category: "shipped" };
    const { text, able } = drawn(look, "merged", {}, shipped);
    expect(text(IDS.tasteSays)[0]).toContain("Alfred drafts a new ticket for it");
    expect(able).toEqual(["Green", "Red"]);
    const late = drawn(look, "merged", picked("missed"), shipped);
    expect(late.note).toContain("this shipped before it was made. Pick it again for a new ticket");
    const drafted = drawn(look, "merged", picked("drafted"), shipped);
    expect(drafted.note).toBe('You picked "Green", and Alfred drafted a new ticket for it.');
  });

  it("isn't there without one", () => {
    expect(drawnTicket(look, NOW, "in_review", { pr: 5 }).by(IDS.taste)).toEqual([]);
  });

  it("that couldn't be changed says why, and holds the merge until the user settles it", () => {
    const why = "Its agent says: “There is no green here.”";
    const one = { ...picked("missed"), why };
    const at = drawn(look, "in_review", one, { category: "needs_yes" });
    expect(at.note).toBe(
      `You picked "Green", but it couldn't be made, so nothing changed. ${why} Pick again, or keep it as it is.`,
    );
    expect(at.text(IDS.because)[0]).toMatch(
      /isn't merged until you pick again or keep it as it is/,
    );
    expect(at.text(IDS.card).join()).toContain("Your pick");
    const [keep] = at.by(IDS.action).filter((node) => words(node).includes("Keep it as it is"));
    expect(at.press(keep)).toEqual([{ do: "ticket", action: "keep" }]);
  });

  it("that waits for a yes says so, and can be let go", () => {
    const more = { category: "needs_yes", yes_again: "the issue changed since you approved it" };
    const at = drawn(look, "awaiting_approval", picked("queued"), more);
    const labels = at.text(IDS.action);
    expect(labels.filter((one) => /Make the change/.test(one))).toHaveLength(1);
    expect(labels.filter((one) => /Keep it as it is/.test(one))).toHaveLength(1);
    expect(labels.join()).not.toContain("Send back");
    expect(at.text(IDS.because)[0]).toMatch(/^The change to your pick .*: the issue changed since/);
    expect(at.text(IDS.card).join()).toContain("Your pick");
  });

  it("says beside the answers that others put commits there, which a change goes on top of", () => {
    const others =
      "Its pull request also holds commits iStack didn't make. The change goes on top of them.";
    const says = (state: TicketState, one: Partial<TasteView>, more: object) =>
      drawn(look, state, one, more).text(IDS.tasteSays).join();
    expect(says("in_review", {}, { others_commits: true })).toContain(others);
    const waits = { others_commits: true, category: "working", start };
    expect(says("approved", picked("queued"), waits)).toContain(others);
    expect(says("in_review", {}, {})).not.toContain("commits");
    expect(says("merged", {}, { others_commits: true, category: "shipped" })).not.toContain(
      "commits",
    );
  });
});
