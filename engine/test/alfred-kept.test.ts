// The repo's files, kept while Alfred waits for an answer so the next one doesn't fetch them again:
// only for that request, only as long as GitHub has the same, and gone with it however it ends.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ClaudeTurn } from "../../test-support/alfred-claude-cli.ts";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";

let a: AlfredWorld;
afterEach(async () => {
  vi.useRealTimers();
  await a.close();
});

/** An Alfred who has asked his first question, with git's commands noted; answers his folder. */
async function asked(...then: ClaudeTurn[]): Promise<string> {
  a = await alfredWorld([{ answer: question("Which?") }, ...then]);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const shim = `#!/bin/sh\necho "$*" >> '${a.file("git.txt")}'\nexec '${real}' "$@"\n`;
  await writeFile(join(a.w.bin, "git"), shim, { mode: 0o755 });
  expect(await a.say("a thing")).toMatchObject({ phase: "asking" });
  const [dir = ""] = await folders();
  return dir;
}
const folders = async () =>
  (await a.claudeCalls()).map(({ args }) => dirname(args[args.indexOf("--add-dir") + 1] ?? ""));
const fetches = async () =>
  (await readFile(a.file("git.txt"), "utf8")).split("\n").filter((line) => / fetch /.test(line));
const kept = () => a.store((store) => store.alfredRequest(REPO));

it("his next answer reads the same files, without fetching them again", async () => {
  const dir = await asked({ answer: question("And which?") }, { answer: drafts("One") });
  // Only the repo's files, and only this user can read them.
  expect(readdirSync(dir)).toEqual(["clone"]);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(await a.more("this")).toMatchObject({ phase: "asking" });
  expect(await a.more("that")).toMatchObject({ phase: "drafted" });
  expect(await folders()).toEqual([dir, dir, dir]);
  expect(await fetches()).toHaveLength(1);
  const calls = await a.claudeCalls();
  expect(calls[2]?.clone).toEqual(calls[0]?.clone);
  expect(calls[2]?.files).toEqual([]); // his desk is empty each time
  expect(existsSync(dir)).toBe(false); // once he drafted
  expect(kept()).toMatchObject({ dir: null, copy: null });
});

it("files that changed on GitHub since are fetched again", async () => {
  const dir = await asked({ answer: drafts("One") });
  await writeFile(join(a.w.checkout, "NEW.md"), "new");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: a.w.checkout,
    });
  git("add", ".");
  git("commit", "-qm", "new");
  git("push", "-q", "origin", "main");
  await a.more("this");
  expect((await a.claudeCalls())[1]?.clone).toContain("NEW.md");
  expect(await fetches()).toHaveLength(2);
  expect(existsSync(dir)).toBe(false);
});

it("a cancel removes them", async () => {
  const dir = await asked();
  const { request } = await a.state();
  await a.call(ROUTES.alfredCancel, { request });
  expect(existsSync(dir)).toBe(false);
  expect(kept()).toMatchObject({ phase: "cancelled", dir: null, copy: null });
});

it("a failure removes them", async () => {
  const dir = await asked({ result: { is_error: true } });
  expect(await a.more("this")).toMatchObject({ phase: "failed" });
  expect(existsSync(dir)).toBe(false);
});

it("the engine's stop removes them, and the question can still be answered", async () => {
  const dir = await asked({ answer: drafts("One") });
  await a.alfred.stop();
  expect(existsSync(dir)).toBe(false);
  const next = a.newAlfred();
  const { request, question: open } = next.state();
  await next.send({ text: "this", request, question: open?.id });
  await next.idle();
  expect(next.state()).toMatchObject({ phase: "drafted" });
});

it("after a crash the next engine removes them, and the question stays open", async () => {
  const dir = await asked();
  a.store((store) => {
    const now = store.alfredRequest(REPO);
    if (now) store.putAlfredRequest({ ...now, owner_pid: 2 ** 30, owner_started: "long ago" }, "");
  });
  await a.newAlfred().start();
  expect(existsSync(dir)).toBe(false);
  expect(kept()).toMatchObject({ phase: "asking", dir: null, copy: null });
});

it("they go when no answer comes for half an hour", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const dir = await asked();
  await vi.advanceTimersByTimeAsync(29 * 60_000);
  expect(existsSync(dir)).toBe(true);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  vi.useRealTimers();
  await expect.poll(() => existsSync(dir)).toBe(false);
  expect(await a.state()).toMatchObject({ phase: "asking" });
});
