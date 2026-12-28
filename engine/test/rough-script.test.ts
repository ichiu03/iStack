// The skill's scripts on a call, for rough versions: what `rough.sh` refuses, that a page opens only when
// it is asked for, and what `file-drafts.sh` says of one that no draft names.
import { chmod, mkdir, readdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ticketBody } from "../../test-support/alfred-world.ts";
import { callCopy } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { startEngine } from "../src/server.ts";

let x: RoughWorld;
afterEach(() => x.close());

/** Puts a program in the place of `name` that notes what it is given in `<name>.txt`. */
async function noting(name: string) {
  const file = join(x.w.bin, name);
  await writeFile(file, `#!/bin/sh\necho "$@" >> '${x.file(`${name}.txt`)}'\n`);
  await chmod(file, 0o755);
  return () => readFile(x.file(`${name}.txt`), "utf8").catch(() => "");
}

it("refuses what it can't read, and leaves iStack nothing of it", async () => {
  x = await roughWorld();
  for (const args of [
    ["--build", "", x.file("drafts")],
    ["--build", "A title", x.file("none")],
    ["--measure", "A title"],
    ["--stop", "../../else"],
    ["--open"],
    ["--else"],
  ]) {
    const { code, said } = await x.script("rough.sh", args, "words");
    expect([code, said.split("\n")[0]]).toEqual([2, expect.stringContaining("rough.sh")]);
  }
  expect(await x.script("rough.sh", ["--build", "A title", x.file("drafts")])).toEqual({
    ...{ code: 2, said: "Say on stdin what it is to settle." },
  });
  expect(await readdir(x.file("rough-asked")).catch(() => [])).toEqual([]);
  expect((await x.say()).said).toBe("no rough versions");
});

it("opens a page only when it is asked to, and says when there is none", async () => {
  x = await roughWorld();
  const opened = await noting("open");
  const id = await x.ask("--build", 'Its "list" $(id) — ünï', "Wide `or` $HOME?");
  expect((await x.say("--open", id)).said).toBe(`There is no page to open for ${id}.`);
  const [made] = await x.look();
  expect(made?.title).toBe('Its "list" $(id) — ünï');
  expect((await x.claude.calls())[0]?.stdin).toContain("Wide `or` $HOME?");
  await x.say();
  expect(await opened()).toBe("");
  expect((await x.say("--open", id)).code).toBe(0);
  expect(await opened()).toBe(`${x.file(`rough/${id}/open.html`)}\n`);
});

it("is told of on the dry run of a draft when no draft names it", async () => {
  x = await roughWorld();
  const id = await x.ask();
  await mkdir(x.file("drafts"), { recursive: true });
  const draft = (why: string) =>
    writeFile(
      x.file("drafts/01-it.md"),
      `---\ntitle: It\ntype: docs\n---\n${ticketBody({ Why: why }).replace("### Type\ndocs\n\n", "")}`,
    );
  const dry = () => x.script("file-drafts.sh", [x.file("drafts"), "--only", "01"]);
  await draft("So.");
  const first = await dry();
  expect(first.said).toContain(`note: no draft names ${id}`);
  await draft(`So. \`${id}\``);
  const { code, said } = await dry();
  expect(said).not.toContain("note:");
  expect([code, said]).toEqual([first.code, expect.stringContaining("would file: It")]);
});

it("says how each of the skill's scripts is run with a Mac's sed too", async () => {
  x = await roughWorld();
  if (process.platform === "linux") {
    // GNU's sed without what only it knows, as a Mac's is.
    const sed = join(x.w.bin, "sed");
    await writeFile(sed, '#!/bin/sh\nexec /usr/bin/sed --posix "$@"\n', { mode: 0o755 });
  }
  for (const name of ["rough.sh", "agent-drafts.sh"]) {
    const { code, said } = await x.script(name, ["--else"]);
    expect([code, said.split("\n")[0]]).toEqual([2, expect.stringMatching(`^${name} +prints`)]);
    expect(said).toContain(`\n${name} --seen <id>`);
  }
});

it("refuses what is too long to keep whole, and says by how much", async () => {
  x = await roughWorld();
  const make = (title: string, words: string) =>
    x.script("rough.sh", ["--build", title, x.file("drafts")], words);
  const most = "ü".repeat(20_000);
  for (const [title, words, why] of [
    ["The list", `${most}x`, "What it is to settle has 20001 characters, and 20000 is the most."],
    ["The list", "x".repeat(300_000), "What it is to settle has 300000 characters"],
    ["x".repeat(121), "Wide?", "The title has 121 characters, and 120 is the most."],
  ] as const) {
    expect(await make(title, words)).toMatchObject({ code: 2, said: expect.stringContaining(why) });
  }
  expect(await readdir(x.file("rough-asked")).catch(() => [])).toEqual([]);
  expect(await readFile(x.file("drafts/rough.txt"), "utf8").catch(() => "")).toBe("");
  expect((await make("ü".repeat(120), most)).code).toBe(0);
  const [made] = await x.look();
  expect(x.row(made?.id ?? "")).toMatchObject({ title: "ü".repeat(120), ask: most });
});

it("lets only so many wait, and still takes what is said of them", async () => {
  x = await roughWorld();
  const folder = x.file("rough-asked");
  await mkdir(folder);
  for (let n = 1; n <= 19; n++) await writeFile(join(folder, `${n}.json`), "{}");
  const last = await x.ask();
  expect(last).toMatch(/^rough-/);
  const { code, said } = await x.script(
    "rough.sh",
    ["--build", "One more", x.file("drafts")],
    "Which?",
  );
  expect([code, said]).toEqual([
    1,
    "20 asks wait for iStack already, and 20 is the most. Open iStack on their repo first.",
  ]);
  expect((await x.say("--stop", last)).code).toBe(0);
  expect(await readdir(folder)).toHaveLength(21);
});

it("reads and removes nothing through a link, nor anything that isn't a file", async () => {
  x = await roughWorld();
  const [elsewhere, folder] = [x.file("elsewhere"), x.file("rough-asked")];
  await mkdir(elsewhere);
  const ask = { id: "rough-0000000a", does: "make", kind: "sketch", title: "It", ask: "Which?" };
  await writeFile(join(elsewhere, "package.json"), JSON.stringify({ ...ask, repo: "owner/repo" }));
  await symlink(elsewhere, folder);
  expect(await x.look()).toEqual([]);
  expect(await readdir(elsewhere)).toEqual(["package.json"]);
  const { code, said } = await x.say("--seen", "rough-0000000a");
  expect([code, said]).toEqual([1, expect.stringContaining("rough-asked is a link")]);
  await x.script("rough.sh", ["--build", "It", x.file("drafts")], "Which?");
  expect(await readdir(elsewhere)).toEqual(["package.json"]);
  await unlink(folder);
  await mkdir(join(folder, "1.json"), { recursive: true });
  await writeFile(join(folder, "1.json", "kept"), "");
  await symlink(join(elsewhere, "package.json"), join(folder, "2.json"));
  const id = await x.ask(); // which neither holds up
  expect(await x.look()).toMatchObject([{ id, state: "done" }]);
  expect(await readdir(folder, { recursive: true })).toEqual(["1.json", "2.json", "1.json/kept"]);
});

it("leaves one for another repo until iStack is on that one, and says so", async () => {
  x = await roughWorld();
  const [ours, theirs] = [x.call.copy, await callCopy(x.file("theirs"), "Else/where")];
  const other = x.engine({ repo: "else/where" });
  const server = await startEngine({
    ...{ port: 0, build: "test", gh: async () => "", repo: "owner/repo", rough: x.rough },
    ...{ registryFile: x.file("agents.yaml"), settingsFile: x.file("settings") },
    ...{ ledgerFile: x.file("ledger.jsonl"), ticketsFile: x.file("conductor.db") },
  });
  try {
    x.call.port = String((server.address() as AddressInfo).port);
    x.call.copy = theirs;
    const make = ["--build", "Their list", x.file("drafts")];
    const { said } = await x.script("rough.sh", make, "Wide?");
    expect(said).toMatch(
      /^rough-\w+: iStack is on owner\/repo and this is about another repo, so it waits until/,
    );
    const id = said.split(":")[0] as string;
    const [file = ""] = await readdir(x.file("rough-asked"));
    const text = await readFile(x.file(`rough-asked/${file}`), "utf8");
    expect(JSON.parse(text).repo).toBe("Else/where");
    expect(text).not.toContain("not-a-login");
    expect(await x.look()).toEqual([]);
    const why =
      "What a call asked for waits until iStack is on its repo: it is for Else/where, and iStack is on owner/repo.";
    expect(x.rough.look().left).toBe(why);
    expect((await x.say()).said).toContain(why);
    // What this repo has is no news for a call about the other, nor the other way round.
    x.call.copy = ours;
    const own = await x.ask();
    expect(await x.look()).toMatchObject([{ id: own, state: "done" }]);
    x.call.copy = theirs;
    expect((await x.say()).said).toBe(
      `iStack is on owner/repo, so there are none here for this repo yet.\n${why}`,
    );
    // Said of theirs, it waits as well; and once iStack is on their repo, it is all done.
    await x.say("--stop", id);
    await x.look();
    expect(await readdir(x.file("rough-asked"))).toHaveLength(2);
    await other.poll();
    await other.idle();
    expect(x.row(id)).toMatchObject({ repo: "else/where", state: "stopped" });
    expect(await readdir(x.file("rough-asked"))).toEqual([]);
    expect(other.look().left).toBeNull();
    await x.rough.poll();
    expect(x.rough.look().left).toBeNull();
  } finally {
    await new Promise((done) => server.close(done));
  }
});

it("asks for nothing where no repo can be told", async () => {
  x = await roughWorld();
  x.call.copy = x.w.dir;
  const { code, said } = await x.script("rough.sh", ["--build", "It", x.file("drafts")], "Wide?");
  expect([code, said]).toEqual([1, expect.stringContaining("This isn't a copy of a repo")]);
});
