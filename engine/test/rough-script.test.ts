// The skill's scripts on a call, for rough versions: what `rough.sh` refuses, that a page opens only when
// it is asked for, and what `file-drafts.sh` says of one that no draft names.
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ticketBody } from "../../test-support/alfred-world.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";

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
