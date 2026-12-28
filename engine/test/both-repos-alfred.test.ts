// Alfred with iStack on two repos (engine/src/repo-work.ts): each request is about one repo, whose code he
// reads and on whose GitHub alone he files.
import { execFileSync } from "node:child_process";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { drafts, fakes } from "../../test-support/alfred-world.ts";
import { engineOver } from "../../test-support/both-repos-world.ts";
import { askEngine, ON, OWN, ownRegistry, SECOND } from "../../test-support/repo-pair.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import { type AlfredState, ROUTES } from "../src/api.ts";

const FLOW = { timeout: 60_000 };
const SOON = { timeout: 20_000 };

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** An engine on both, whose `gh` answers for each from a GitHub of its own; he answers with these. */
async function world(...titles: string[]) {
  const turns = titles.map((title) => ({ answer: drafts(title) }));
  const [own, second] = [await fakes(turns), await fakes([], { files: ["pnpm-lock.yaml"] })];
  const { w, file } = own;
  await writeFile(join(second.w.checkout, "only-in-second.md"), "Theirs.\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: second.w.checkout,
    });
  git("add", ".");
  git("commit", "-qm", "Theirs");
  git("push", "-q", "origin", "main");
  await rename(join(w.bin, "gh"), join(w.bin, "gh-own"));
  const both = `#!/bin/sh
case "$GH_REPO $*" in *${SECOND}*) exec '${join(second.w.bin, "gh")}' "$@";; esac
exec '${join(w.bin, "gh-own")}' "$@"
`;
  await writeFile(join(w.bin, "gh"), both, { mode: 0o755 });
  await writeFile(file("agents.yaml"), await ownRegistry());
  await writeFile(file("settings"), ON);
  const gh = async (args: string[]) =>
    execFileSync(join(w.bin, "gh"), args, { encoding: "utf8", env: w.env });
  const remote = (repo: string) => (repo === SECOND ? second.w.origin : w.origin);
  const engine = await engineOver({
    ...{ dir: w.dir, gh, env: w.env, remote, now: () => new Date(), reviewers: [] },
  });
  closing.push(() => engine.stop());
  await expect
    .poll(async () => (await askEngine(engine.port, "GET", ROUTES.repos)).body.repos.length, SOON)
    .toBe(2);
  const alfred = async (about?: string) => {
    const path = about ? `${ROUTES.alfred}?repo=${about}` : ROUTES.alfred;
    return (await askEngine(engine.port, "GET", path)).body as AlfredState;
  };
  const post = (path: string, body: object) => askEngine(engine.port, "POST", path, body);
  return { own, second, file, alfred, post };
}

it(
  "files a request about the second repo there and nowhere else, having read that repo",
  FLOW,
  async () => {
    const a = await world("A page for the second", "A page for its own");
    const titles = async () =>
      (await Promise.all([a.own.github(), a.second.github()])).map(({ issues }) =>
        issues.map(({ number, title }) => [number, title]),
      );
    const about = { repo: SECOND };
    expect(await a.post(ROUTES.alfredSend, { ...about, text: "a page" })).toMatchObject({
      status: 200,
    });
    await expect.poll(async () => (await a.alfred(SECOND)).phase, SOON).toBe("drafted");
    expect(
      (await a.own.claudeCalls()).map(({ clone }) => clone.includes("only-in-second.md")),
    ).toEqual([true]);
    // iStack's own Alfred knows of no such request, and can't file it.
    expect(await a.alfred()).toMatchObject({ phase: "idle", request: null });
    const { request, version } = await a.alfred(SECOND);
    expect((await a.post(ROUTES.alfredFile, { request, version })).status).toBeGreaterThanOrEqual(
      400,
    );
    expect(await titles()).toEqual([[], []]);

    await a.post(ROUTES.alfredFile, { ...about, request, version });
    await expect.poll(async () => (await a.alfred(SECOND)).phase, SOON).toBe("filed");
    expect(await titles()).toEqual([[], [[41, "A page for the second"]]]);

    // One that names no repo is about iStack's own, whose next number is the same.
    await a.post(ROUTES.alfredSend, { text: "a page" });
    await expect.poll(async () => (await a.alfred()).phase, SOON).toBe("drafted");
    const ours = await a.alfred();
    await a.post(ROUTES.alfredFile, { request: ours.request, version: ours.version });
    await expect.poll(async () => (await a.alfred()).phase, SOON).toBe("filed");
    expect(await titles()).toEqual([[[41, "A page for its own"]], [[41, "A page for the second"]]]);
    const tickets = storeAt(a.file("conductor.db"), (s) =>
      s.tickets().map(({ repo, title }) => [repo, title]),
    );
    expect(tickets.sort()).toEqual([
      [SECOND, "A page for the second"],
      [OWN, "A page for its own"],
    ]);
  },
);
