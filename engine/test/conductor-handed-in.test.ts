// What a worker hands in besides its PR, made safe to show (handed-in.ts), and which failures of the
// engine's own calls are from outside the run (outside.ts).
import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { cantDoWorld, ends } from "../../test-support/cant-do-world.ts";
import { handedText, readDrafts } from "../src/conductor/handed-in.ts";
import { isOutside } from "../src/conductor/outside.ts";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: vi.fn(() => "/Users/Jo Smith"),
}));

const TOKEN = `ghp_${"c".repeat(36)}`;

describe("a worker's own words", () => {
  it("leave no part of the user's name when the home folder has a space in it", () => {
    expect(homedir()).toBe("/Users/Jo Smith");
    const text = "See /Users/Jo Smith/notes.txt, in /Users/Jo Smith.";
    expect(handedText(text, "/Users/Jo Smith/.istack/work/x")).toBe("See a local file, in ~.");
    const file = "/Users/Jo Smith/.istack/work/x/docs/a.md is gone.";
    expect(handedText(file, "/Users/Jo Smith/.istack/work/x")).toBe("docs/a.md is gone.");
    expect(handedText("/Users/Jo Smithson/a", "/w")).not.toContain("~son");
  });

  it("hold no secret in a problem's title", () => {
    expect(readDrafts(`## The key ${TOKEN} is old\nIt is in the docs.\n`, "/w")).toEqual([
      { title: "(left out: it holds what looks like a GitHub token)", body: "It is in the docs." },
    ]);
  });

  it("are a fixed sentence when a ticket problem has none that can be seen", async () => {
    const x = await cantDoWorld();
    const attempt = await x.run(`printf '\\342\\200\\213' > "$box/ticket-problem.md"\n${ends()}`);
    await x.close();
    expect(attempt).toMatchObject({
      ...{ outcome: "ticket_problem", reason: "It didn't say what is wrong." },
    });
  });
});

describe("a failure of the engine's own call", () => {
  it.each([
    "error connecting to api.github.com",
    "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
    "HTTP 502: Bad Gateway (https://api.github.com/graphql)",
    "HTTP 401: Bad credentials",
    "API rate limit exceeded for user ID 1.",
    "To get started with GitHub CLI, please run: gh auth login",
    "spawn gh ENOENT",
    "git push took over 300 s",
    'Post "https://api.github.com/graphql": EOF',
  ])("is from outside: %s", (words) => {
    expect(isOutside(new Error(words))).toBe(true);
    expect(isOutside(Object.assign(new Error("Command failed: gh x"), { stderr: words }))).toBe(
      true,
    );
  });

  it.each([
    "GraphQL: No commits between main and istack/7/claude-code/1 (createPullRequest)",
    "HTTP 422: Validation Failed",
    "HTTP 404: Not Found",
    "git push failed: ! [remote rejected] x -> x (timed out waiting for the hook)",
    "Command failed: gh pr create --title Fix the HTTP 502 and the ECONNRESET\nGraphQL: too long",
  ])("is about the run: %s", (words) => {
    expect(isOutside(new Error(words))).toBe(false);
  });
});
