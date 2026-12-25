// A change called trivial on GitHub's machines is answered by the engine on the Mac, by what came back,
// before it pushes any of it: the same whether its engine stays or goes meanwhile.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";

let world: CloudWorld;
afterEach(() => world.close());

const claims = () => world.read((store) => store.trivials(KEY.repo, KEY.number));
const ranThere = () =>
  world.attempts().map(({ attempt }) => world.read((s) => s.cloudRun({ ...KEY, attempt })) && true);
const opened = () => world.ghCalls.filter(([noun, verb]) => `${noun} ${verb}` === "pr create");
const WHY = "The page in /home/agent/repo/page.md says “the“ twice.";
const SETTINGS = "engine/src/settings.ts";
const REFUSED = { files: { [SETTINGS]: "export const a = 1;\n" }, trivial: WHY };
const HIGH = `it changes ${SETTINGS}, which is high risk`;

describe("a change called trivial in the cloud", { timeout: 60_000 }, () => {
  it("goes in when iStack agrees, and says so with the agent's reason", async () => {
    world = await cloudWorld({ plan: [{ files: { "page.md": "The page.\n" }, trivial: WHY }] });
    await world.approve();
    await world.go();
    expect(ranThere()).toEqual([true]);
    expect(world.attempts()).toMatchObject([{ outcome: "pr", pr: 107 }]);
    expect(claims()).toMatchObject([{ attempt: 1, refused: null }]);
    expect((await world.shown()).without_pstack).toContain(
      'The agent\'s reason: “The page in page.md says "the" twice.”',
    );
  });

  it("is done again there with pstack when iStack doesn't, with nothing of it pushed", async () => {
    world = await cloudWorld({ plan: [REFUSED, REFUSED] });
    await world.approve();
    await world.go();
    expect(world.attempts()).toMatchObject([{ outcome: "not_trivial", pr: null }]);
    expect(claims()).toMatchObject([{ attempt: 1, refused: HIGH }]);
    expect([world.git("ls-remote", "--heads", "origin", "istack/*"), opened()]).toEqual(["", []]);
    await world.go();
    expect(ranThere()).toEqual([true, true]);
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr", pr: 107 });
    const [, second] = await world.calls();
    expect(second?.brief).toContain(
      `iStack didn't take this ticket's change as trivial, because ${HIGH}`,
    );
    expect(claims()).toHaveLength(1);
  });

  it("gets the same answer from the next engine when its own went as the result came", async () => {
    world = await cloudWorld({ plan: [REFUSED, "pr"] });
    await world.approve();
    expect(world.engineThat("killed", "after", "/zip")).toBe("SIGKILL");
    await world.recover();
    expect(world.attempts()).toMatchObject([{ outcome: "not_trivial", pr: null }]);
    expect(claims()).toMatchObject([{ attempt: 1, refused: HIGH }]);
    await world.go();
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr" });
    expect(world.runs()).toHaveLength(2);
    expect(opened()).toHaveLength(1);
  });
});
