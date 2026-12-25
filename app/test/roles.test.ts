// The model and effort of each of Claude's roles in the settings, which every look draws from the core's
// view: what a row says, what a change sends, and that one that can't be saved changes nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Role, RolesSetting, RoleTerms } from "../../engine/src/api.ts";
import { closeCore, coreWindow } from "../../test-support/core-window.ts";

const page = vi.hoisted(() => () => import("../../test-support/drawn.ts"));
vi.mock("../src/looks/index.ts", async () => (await page()).drawn);
vi.mock("../src/window/h.ts", async () => (await page()).nothingDrawn);
afterEach(() => closeCore());

const USUAL: RoleTerms = { model: "claude-opus-5-6", effort: "medium" };
const saved = (over: Partial<RoleTerms> = {}): RolesSetting => ({
  usual: USUAL,
  roles: [
    { role: "builder", ...USUAL, ...over, ...(over.effort && { not_usual: "not the usual one" }) },
    { role: "alfred", ...USUAL },
  ],
  models: [
    { id: "claude-opus-5-6", name: "Opus 5.6" },
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
  ],
});

/** A window with its settings open, on an engine whose setRole is `setRole`. */
async function settingsWith(setRole: (role: Role, change: Partial<RoleTerms>) => unknown) {
  const { engine, press, view } = await coreWindow(10);
  Object.assign(engine, { getRoles: async () => saved(), setRole });
  await press({ do: "panel", panel: "settings" });
  const row = (id: string) => view().settings.models?.rows.find((one) => one.id === id);
  const picked = (id: string) =>
    [row(id)?.models, row(id)?.efforts].map((list) => list?.find((one) => one.on)?.id);
  return { press, row, picked, error: () => view().settings.error };
}

describe("a role's model and effort in the settings", () => {
  it("shows what it runs on, sends only what changed, and says when it isn't the usual", async () => {
    const sent: unknown[] = [];
    const { press, row, picked } = await settingsWith(async (role, change) => {
      sent.push([role, change]);
      return saved(change);
    });
    expect([picked("builder"), row("builder")?.note]).toEqual([
      ["claude-opus-5-6", "medium"],
      null,
    ]);
    await press({ do: "roleEffort", role: "builder", effort: "high" });
    expect(sent).toEqual([["builder", { effort: "high" }]]);
    expect(picked("builder")).toEqual(["claude-opus-5-6", "high"]);
    expect(row("builder")?.note).toBe("Not the usual one");
    expect(row("alfred")?.note).toBeNull();
  });

  it("stays as it was when it can't be saved, and says why", async () => {
    const { press, picked, error } = await settingsWith(async () => {
      throw new Error('Engine answered 500: {"error":"the disk is full"}');
    });
    await press({ do: "roleModel", role: "builder", model: "claude-sonnet-5-5" });
    expect(picked("builder")).toEqual(["claude-opus-5-6", "medium"]);
    expect(error()).toBe("Couldn't save: the disk is full");
  });
});
