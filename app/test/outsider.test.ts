// The outside reviewer in the window: the settings' field, and what a ticket it kept waiting offers.
import { describe, expect, it, vi } from "vitest";
import type { Board, BoardTicket } from "../../engine/src/api.ts";
import { outsiderPart, outsiderView } from "../src/window/core-outsider.ts";
import { buttons, stand } from "../src/window/core-stand.ts";
import { firstState, type State } from "../src/window/core-state.ts";

const named = (login: string, more: Partial<State> = {}): State => ({
  ...{ ...firstState(), ...more },
  board: {
    outside: { login },
    reviews: { state: "on" },
    ready: [],
    waiting: [],
  } as unknown as Board,
});

describe("the outside reviewer in the settings", () => {
  it("is left out until the board says who it is", () => {
    expect(outsiderView(firstState())).toBeNull();
    expect(outsiderView(named(""))).toMatchObject({ text: "", canSave: false, error: null });
  });

  it("says what each known one needs before its silence can end", () => {
    const hint = (login: string) => outsiderView(named(login))?.hint;
    expect(hint("coderabbitai[bot]")).toContain("reviews.auto_approvals");
    expect(hint("greptile-apps[bot]")).toContain("autoApprove");
    expect(hint("chatgpt-codex-connector[bot]")).toContain("never approves");
    expect(hint("mary")).toMatch(
      /^A pull request waits for mary to approve its newest commit .* it comes to you\.$/,
    );
  });

  it("saves what is typed, and keeps what is typed meanwhile", async () => {
    const state = named("", { outsiderText: " mary " });
    const save = vi.fn(async (_: string, keep: (saved: { login: string }) => void) => {
      state.outsiderText = "mary2";
      keep({ login: "mary" });
    });
    const part = outsiderPart({ state, changed() {}, focus() {}, save });
    await part.saveOutsider();
    expect(save.mock.calls[0]?.[0]).toBe(" mary ");
    expect([state.board?.outside, state.outsiderText]).toEqual([{ login: "mary" }, "mary2"]);
    state.outsiderText = "mary"; // no change
    await part.saveOutsider();
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("a ticket the outside reviewer kept waiting", () => {
  const offers = (silent: boolean, autoMerge: "on" | "off") => {
    const ticket = {
      ...{ repo: "me/it", number: 7, state: "needs_user", category: "stopped", github: "open" },
      ...{ pr: 107, reason: "why", outside: { login: "mary", silent }, run: null },
    } as unknown as BoardTicket;
    const state = named("mary", { autoMerge: { auto_merge: autoMerge, held: null } });
    return buttons(stand(ticket, state, 0)).map(({ label }) => label);
  };

  it("goes on without it, or asks it again", () => {
    expect(offers(true, "on")).toEqual(["Merge without it", "Ask it again", "Open pull request"]);
    expect(offers(true, "off")[0]).toBe("Go on without it");
  });

  it("says whether it left words, or nothing at all", () => {
    const tag = (wrote?: true) => {
      const outside = { login: "mary", silent: true, ...(wrote && { wrote }) };
      const ticket = {
        ...{ repo: "me/it", number: 7, state: "needs_user", category: "stopped" },
        ...{ github: "open", pr: 107, reason: "why", outside, run: null },
      } as unknown as BoardTicket;
      return stand(ticket, named("mary"), 0).tag;
    };
    expect([tag(), tag(true)]).toEqual(["No outside review", "No outside approval"]);
  });

  it("goes on without it too when it still asked for changes after the last round", () => {
    expect(offers(false, "on")).toEqual([
      ...["Try again", "Go on without it", "Review again", "Open pull request"],
    ]);
  });
});
