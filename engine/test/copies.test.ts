// Parts of a ticket built side by side (engine/src/copies/copies.ts), by the real command with real git: each in a
// copy of its own, joined one at a time onto one line of commits, or refused, and none of it lost or half there when
// something is cut off.
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copiesWorld } from "../../test-support/copies-world.ts";

const LONG = { timeout: 60_000 };
let w: Awaited<ReturnType<typeof copiesWorld>>;
beforeEach(async () => {
  w = await copiesWorld();
});
afterEach(() => w.close());

/** Has the lead make copies for the api and the ui, and each helper write a file of its own. */
function built() {
  expect(w.run("make", "api=api", "ui=ui,docs/ui.md").ok).toBe(true);
  w.put(w.copy("api", "api/two.txt"), "two\n");
  w.put(w.copy("ui", "docs/ui.md"), "how\n");
}
/** The lead's branch and folder hold just this much. */
const asItWas = (line = ["start"]) => expect([w.line(), w.loose()]).toEqual([line, ""]);

describe("each part's copy", LONG, () => {
  it("is of the lead's last commit, with the packages, and a test run in it writes in no other", () => {
    w.put(join(w.clone, "api/new.txt"), "new\n");
    w.commit("shared");
    const made = w.run("make", "api=api", "ui=ui");
    expect(made.said).toContain(`- api: ${w.copy("api")}, to change only api`);
    expect(readFileSync(w.copy("api", "api/new.txt"), "utf8")).toBe("new\n");
    expect(existsSync(w.copy("api", ".git"))).toBe(false);
    const ran = w.run("run", "api", "test");
    expect(ran.said).toContain("sees api/new.txt api/old.txt api/one.txt ui/one.txt");
    expect(ran.said).toContain("with its package");
    const caches = [w.copy("api"), w.copy("ui"), w.clone].map((dir) =>
      join(dir, "node_modules/.cache"),
    );
    expect(caches.map((path) => existsSync(path))).toEqual([true, false, false]);
    expect(w.run("run", "api", "start").said).toContain("isn't a script this run may start: test");
    // By a program of pnpm 10's, which names the folder it was installed in.
    w.put(w.copy("api", "api/one.txt"), "the copy's\n");
    expect(w.run("run", "api", "tool").said).toBe("the copy's\n\n");
  });

  it.each([
    [
      "two would change the same file",
      ["a=api,ui/one.txt", "b=ui"],
      "a and b would both change ui/one.txt",
    ],
    [
      "they differ only in case, which is one file on a Mac",
      ["a=api/One.txt", "b=API/one.txt"],
      "both change",
    ],
    ["one is for the packages", ["a=api,package.json", "b=ui"], "package.json is for all of them"],
    ["one is a lockfile", ["a=api", "b=pnpm-lock.yaml"], "pnpm-lock.yaml is for all of them"],
    ["one is a migration", ["a=api/migrations/2.sql", "b=ui"], "is for all of them"],
    ["one leads out of the repo", ["a=api/../../x", "b=ui"], "isn't a file or folder in the repo"],
    ["one is elsewhere on the machine", ["a=/etc", "b=ui"], "isn't a file or folder in the repo"],
    ["there is only one", ["a=api"], "takes 2 to 3 names"],
    ["there are four", ["a=api", "b=ui", "c=shared", "d=docs"], "takes 2 to 3 names"],
    ["two have one name", ["a=api", "a=ui"], "all different"],
  ])("isn't made when %s", (_, parts, why) => {
    const { ok, said } = w.run("make", ...parts);
    expect(said).toMatch(/^Refused: /);
    expect([ok, said]).toEqual([false, expect.stringContaining(why)]);
    expect(w.left().filter((name) => name !== "lock.db")).toEqual([]);
  });

  it("isn't made of a folder with work that isn't committed, nor while others are out", () => {
    w.put(join(w.clone, ".bashrc"), ""); // as Claude Code's sandbox leaves one on Linux while a command runs
    w.put(join(w.clone, "api/loose.txt"), "x");
    expect(w.run("make", "api=api", "ui=ui").said).toContain("aren't committed: api/loose.txt");
    rmSync(join(w.clone, "api/loose.txt"));
    built();
    expect(w.run("make", "a=api", "b=ui").said).toContain("still out: api, ui");
    expect(readFileSync(w.copy("ui", "docs/ui.md"), "utf8")).toBe("how\n");
    expect(w.join("api").ok).toBe(true);
  });

  it("isn't made in a repo with no script to check a part by", async () => {
    const none = await copiesWorld([]);
    expect(none.run("make", "api=api", "ui=ui").said).toContain("nothing here can check a part");
    none.close();
  });
});

describe("joined, they", LONG, () => {
  it("are one line of commits, one each, each checked on top of those before it", () => {
    built();
    const gone = w.copy("ui", "ui/one.txt");
    expect(w.run("remove", "ui", gone).said).toBe("Deleted ui/one.txt.\n");
    expect(w.run("remove", "ui", "../api/api/two.txt").said).toContain("isn't a file or folder in");
    expect(w.run("diff", "api").said).toContain("+two");
    const first = w.join("api");
    expect(first.said).toMatch(/Joined api as \w{8}: api\/two\.txt\. Still out: ui\./);
    const second = w.join("ui");
    expect(second.said).toContain("sees api/old.txt api/one.txt api/two.txt ui/two.txt");
    expect(second.said).toContain("None is out any more: run the checks for the whole");
    asItWas(["Add ui", "Add api", "start"]);
    expect(w.git("log", "--merges", "--format=%s")).toBe("");
    expect([w.read("api/two.txt"), w.read("docs/ui.md")]).toEqual(["two\n", "how\n"]);
    expect(existsSync(join(w.clone, "ui/one.txt"))).toBe(false);
    expect(w.left().filter((name) => ["api", "ui"].includes(name))).toEqual([]);
    expect(w.run("make", "a=api", "b=ui").ok).toBe(true);
  });

  const theirs = (path: string, more = "x") => w.put(w.copy("api", path), more);
  it.each<[string, () => void, string]>([
    ["a file of another's", () => theirs("ui/one.txt"), "that aren't its own (api): ui/one.txt"],
    ["a file of nobody's", () => theirs("README.md"), "that aren't its own (api): README.md"],
    ["a file gone that isn't its own", () => rmSync(w.copy("api", "shared/s.txt")), "shared/s.txt"],
    [
      "what says which packages there are",
      () => theirs("api/package.json"),
      "that are for you alone",
    ],
    [
      "a link",
      () => symlinkSync("/etc/passwd", w.copy("api", "api/link")),
      "a link or a repository",
    ],
    [
      "a file into a folder",
      () => {
        rmSync(w.copy("api", "api/old.txt"));
        theirs("api/old.txt/new.txt");
      },
      "a folder where a file was",
    ],
    [
      "a name in case alone",
      () => {
        w.git("config", "core.ignorecase", "true"); // as git sets it on a Mac, where the two are one file
        const isOne = existsSync(w.copy("api", "api/ONE.txt"));
        if (isOne) rmSync(w.copy("api", "api/one.txt")); // else what is written there keeps its old name
        theirs("api/ONE.txt");
      },
      "in case alone: api/ONE.txt",
    ],
  ])("aren't when one changed %s, and that one is done again on top", (_, does, why) => {
    built();
    does();
    const { ok, said } = w.join("api");
    expect([ok, said]).toEqual([false, expect.stringContaining(why)]);
    expect(said).toContain("have it done again in your own folder, on top of the rest");
    asItWas();
    expect(w.join("api").said).toContain("api was refused, so it isn't out any more");
    expect(readFileSync(w.copy("api", "api/two.txt"), "utf8")).toBe("two\n"); // still there to read
    expect(w.join("ui").said).toContain("None is out any more");
  });

  it("aren't when the lead's branch has the same file changed since", () => {
    built();
    w.put(w.copy("api", "api/one.txt"), "mine\n");
    w.put(join(w.clone, "api/one.txt"), "the lead's\n");
    expect(w.join("api").said).toContain(
      "your own folder has changes that aren't committed: api/one.txt",
    );
    w.commit("meanwhile");
    expect(w.join("api").said).toContain("others changed the same files since: api/one.txt");
    asItWas(["meanwhile", "start"]);
    expect(w.read("api/one.txt")).toBe("the lead's\n");
  });

  it("aren't while a check fails on the joined code, which leaves the lead's folder as it was", () => {
    built();
    w.join("api");
    w.put(w.copy("ui", "ui/one.txt"), "broken\n");
    const { ok, said } = w.join("ui");
    expect([ok, said]).toEqual([false, expect.stringContaining("`test` fails with it on top")]);
    asItWas(["Add api", "start"]);
    w.put(w.copy("ui", "ui/one.txt"), "mended\n");
    expect(w.join("ui").ok).toBe(true);
    asItWas(["Add ui", "Add api", "start"]);
    expect(w.read("ui/one.txt")).toBe("mended\n");
  });

  /** Has api's part need a file that the repo ignores, or an install makes, and make it in its copy alone. */
  const needing = (path: string) => {
    built();
    theirs("api/two.txt", `needs ${path}\n`);
    theirs(path, "made by hand\n");
    expect(w.run("run", "api", "test").ok).toBe(true);
  };

  it("aren't by a check that passes only with what the repo ignores, which stays to be read", () => {
    needing("api/build/of.txt");
    const { ok, said } = w.join("api");
    expect([ok, said]).toEqual([
      false,
      expect.stringContaining("without what the repo ignores of it (api/build/)"),
    ]);
    asItWas();
    theirs("api/two.txt", "two\n");
    expect(w.join("api").said).toContain(
      `Not joined, as the repo ignores it: api/build/. That stays in ${w.copy("api")}, to read.`,
    );
    expect(readFileSync(w.copy("api", "api/build/of.txt"), "utf8")).toBe("made by hand\n");
    asItWas(["Add api", "start"]);
  });

  it("aren't by a check that passes only with a package that the part put there", () => {
    needing("node_modules/of.txt");
    expect(w.join("api").ok).toBe(false);
    asItWas();
  });

  it("aren't when one breaks another joined before it, whose own check runs again", () => {
    built();
    expect(w.join("api").ok).toBe(true);
    w.put(w.copy("ui", "ui/one.txt"), "broken\n");
    const { ok, said } = w.join("ui", "tool");
    expect([ok, said]).toEqual([false, expect.stringContaining("`test` fails with it on top")]);
    expect(said).toContain("That is a check of a part joined before");
    asItWas(["Add api", "start"]);
  });

  it.each(["test a && tool", "test; tool", "test | cat", "test $(tool)", "test 'a b'"])(
    "aren't by a check that a shell would read as more: %s",
    (check) => {
      built();
      expect(w.join("api", check).said).toContain("isn't one script with plain arguments");
      asItWas();
    },
  );

  it("take the place of nothing in the lead's folder that git ignores there", () => {
    const [own, folder] = [join(w.clone, "api/x/build"), join(w.clone, "ui/build")];
    w.put(own, "the lead's\n");
    w.put(folder, "the lead's\n");
    built();
    theirs("api/x/.gitignore", "!build\n");
    theirs("api/x/build");
    expect(w.join("api").said).toContain("api/x/build is in your own folder too");
    w.put(w.copy("ui", "ui/.gitignore"), "!build\n");
    w.put(w.copy("ui", "ui/build/deep.txt"), "x\n");
    expect(w.join("ui").said).toContain("Failed, and nothing was joined");
    expect([own, folder].map((path) => readFileSync(path, "utf8"))).toEqual([
      "the lead's\n",
      "the lead's\n",
    ]);
    asItWas();
    expect(w.run("drop", "ui").ok).toBe(true);
  });

  it("have all they made dropped when the lead says so", () => {
    built();
    expect(w.run("drop", "ui").ok).toBe(true);
    expect([existsSync(w.copy("ui")), w.join("ui").said]).toEqual([
      false,
      expect.stringContaining("ui was dropped"),
    ]);
    expect(w.join("api").said).toContain("None is out any more");
  });

  it("are followed by the checks for the whole, also when the last is dropped", () => {
    built();
    w.join("api");
    expect(w.run("drop", "ui").said).toContain(
      "None is out any more: run the checks for the whole",
    );
  });
});

describe("what an agent plants in a copy", LONG, () => {
  it("runs nothing as it is joined, and stays out of the branch", () => {
    built();
    const mark = join(w.root, "ran");
    const run = join(w.root, "run.sh");
    writeFileSync(run, `#!/bin/sh\ntouch '${mark}'\ncat\n`, { mode: 0o755 });
    // A whole git folder, whose settings and hooks run it at any git command there.
    const evil = w.copy("api", ".git");
    mkdirSync(join(evil, "hooks"), { recursive: true });
    w.put(join(evil, "HEAD"), "ref: refs/heads/main\n");
    for (const dir of ["refs", "objects"]) mkdirSync(join(evil, dir));
    const settings = `[core]\n\tfsmonitor = ${run}\n\thooksPath = ${join(evil, "hooks")}\n[filter "x"]\n\tclean = ${run}\n\tsmudge = ${run}\n[diff "x"]\n\ttextconv = ${run}\n`;
    w.put(join(evil, "config"), settings);
    for (const hook of ["post-merge", "post-checkout", "reference-transaction"])
      writeFileSync(join(evil, "hooks", hook), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    w.put(w.copy("api", "api/.gitattributes"), "* filter=x diff=x\n");
    expect([w.run("diff", "api").ok, w.join("api").ok]).toEqual([true, true]);
    expect(existsSync(mark)).toBe(false);
    asItWas(["Add api", "start"]);
    expect(w.git("show", "--name-only", "--format=").split("\n")).toEqual([
      "api/.gitattributes",
      "api/two.txt",
    ]);
  });

  it("can't have another folder joined in its place, by a link or a .git file", () => {
    built();
    const other = join(w.root, "other");
    renameSync(w.copy("api"), other);
    symlinkSync(other, w.copy("api"));
    expect(w.join("api").said).toContain("isn't a folder any more");
    expect(w.run("drop", "api").ok).toBe(true);
    expect([existsSync(w.copy("api")), existsSync(join(other, "api/two.txt"))]).toEqual([
      false,
      true,
    ]);
    asItWas();
    w.put(w.copy("ui", ".git"), `gitdir: ${join(w.root, "elsewhere")}\n`);
    expect(w.join("ui").ok).toBe(true);
    asItWas(["Add ui", "start"]);
    expect(existsSync(join(other, "docs"))).toBe(false);
  });

  it("isn't written through: a folder of the lead's that is a link in the copy is refused", () => {
    built();
    const outside = join(w.root, "outside");
    mkdirSync(outside);
    rmSync(w.copy("api", "ui"), { recursive: true });
    symlinkSync(outside, w.copy("api", "ui"));
    expect(w.join("api").said).toContain("that aren't its own (api): ui");
    expect(existsSync(join(outside, "one.txt"))).toBe(false);
    asItWas();
  });
});

describe("when something is cut off", LONG, () => {
  /** The repo's own test holds on, once it has said so, until this file is there. */
  const until = () => join(w.root, "go-on");
  function slowly() {
    const waits = `import { existsSync as isThere } from "node:fs";
console.log("began");
while (!isThere(${JSON.stringify(until())})) await new Promise((go) => setTimeout(go, 20));
`;
    w.put(join(w.clone, "test.mjs"), `${waits}${w.read("test.mjs")}`);
    w.commit("slow");
    built();
  }
  /** Joins it, and answers once its check is going. */
  async function joining(name: string) {
    const going = w.joining(name);
    let said = "";
    await new Promise<void>((resolve) =>
      going.stdout?.on("data", (chunk) => {
        said += chunk;
        if (said.includes("began")) resolve();
      }),
    );
    return going;
  }

  it("a join in the middle of its checks left nothing, and is done again", async () => {
    slowly();
    const going = await joining("api");
    going.kill("SIGKILL");
    await once(going, "exit");
    writeFileSync(until(), "");
    asItWas(["slow", "start"]);
    expect(w.join("api").ok).toBe(true);
    asItWas(["Add api", "slow", "start"]);
  });

  it("two joins at once are one after the other", async () => {
    slowly();
    const first = await joining("api");
    const said = w.join("ui").said;
    writeFileSync(until(), "");
    expect((await once(first, "exit"))[0]).toBe(0);
    expect(said).toContain("another copy is being made or joined: wait for that");
    asItWas(["Add api", "slow", "start"]);
    expect(w.join("ui").ok).toBe(true);
    asItWas(["Add ui", "Add api", "slow", "start"]);
  });

  /** What git may have done of a join as it is ended: some of the files, and its lock is still there. */
  const half = () => `cd '${w.clone}'; : > api/two.txt; rm api/old.txt; touch .git/index.lock`;

  it("a join killed as git moves the lead's files is taken out by the next command, and done again", () => {
    built();
    rmSync(w.copy("api", "api/old.txt"));
    w.whenGit("merge", `${half()}; kill -KILL $PPID; exit 1`);
    expect(w.join("api").ok).toBe(false);
    w.plainGit();
    expect(w.loose()).not.toBe("");
    expect(w.join("ui").ok).toBe(true);
    asItWas(["Add ui", "start"]);
    expect(w.join("api").ok).toBe(true);
    asItWas(["Add api", "Add ui", "start"]);
  });

  it("what the lead wrote since in a file of a join that was killed stays, until it is committed", () => {
    built();
    rmSync(w.copy("api", "api/old.txt"));
    w.put(w.copy("api", "api/one.txt"), "the part's\n");
    w.whenGit("merge", `${half()}; echo "the part's" > api/one.txt; kill -KILL $PPID; exit 1`);
    expect(w.join("api").ok).toBe(false);
    w.plainGit();
    w.put(join(w.clone, "api/one.txt"), "the lead's\n");
    expect(w.run("drop", "api").said).toContain("were changed since: api/one.txt. Commit those");
    expect(w.read("api/one.txt")).toBe("the lead's\n");
    w.git(
      "-c",
      "user.name=w",
      "-c",
      "user.email=w@example.com",
      "commit",
      "-qm",
      "mine",
      "api/one.txt",
    );
    expect(w.run("drop", "api").ok).toBe(true);
    asItWas(["mine", "start"]);
    expect([w.read("api/one.txt"), w.read("api/old.txt")]).toEqual(["the lead's\n", "old\n"]);
  });

  it("a join that fills the disk leaves no file half written, which isn't the lead's work", () => {
    built();
    const text = "the part's, whole\n";
    w.put(w.copy("api", "api/one.txt"), text);
    w.put(w.copy("api", "api/new.txt"), text);
    const cut = 'printf "the part\'s" | tee api/one.txt > api/new.txt';
    w.whenGit("merge", `cd '${w.clone}'; ${cut}; echo 'No space left on device' >&2; exit 1`);
    expect(w.join("api").said).toContain("Failed, and nothing was joined: git merge");
    w.plainGit();
    asItWas(["start"]);
    expect([w.read("api/one.txt"), w.loose()]).toEqual(["one\n", ""]);
    expect(w.join("api").ok).toBe(true);
    expect([w.read("api/one.txt"), w.read("api/new.txt")]).toEqual([text, text]);
  });

  it("a join that can't move the branch leaves none of it staged", () => {
    built();
    w.put(w.copy("api", "api/one.txt"), "the part's\n");
    const lock = join(w.clone, ".git/refs/heads/main.lock");
    writeFileSync(lock, "");
    expect(w.join("api").said).toContain("Failed, and nothing was joined");
    rmSync(lock);
    asItWas(["start"]);
    expect(w.loose()).toBe("");
    expect(w.join("api").ok).toBe(true);
    asItWas(["Add api", "start"]);
  });

  it("a join that finds git's lock taken leaves nothing to put back over the lead's work", () => {
    built();
    w.put(w.copy("api", "api/one.txt"), "the part's\n");
    const lock = join(w.clone, ".git/index.lock");
    writeFileSync(lock, "");
    expect(w.join("api").said).toContain("Failed, and nothing was joined");
    rmSync(lock);
    w.put(join(w.clone, "api/one.txt"), "the lead's\n");
    expect(w.run("drop", "api").ok).toBe(true);
    expect(w.read("api/one.txt")).toBe("the lead's\n");
  });

  it("a good part isn't refused for a join of it that was killed as its copy was got ready", () => {
    built();
    w.join("api");
    w.whenGit("--reset", `"$git" "$@"; kill -KILL $PPID; exit 0`);
    expect(w.join("ui").ok).toBe(false);
    w.plainGit();
    expect(w.join("ui").ok).toBe(true);
    asItWas(["Add ui", "Add api", "start"]);
  });

  it("a join killed right after that is known to be on the branch", () => {
    built();
    w.put(w.copy("api", "api/build/of.txt"), "ignored\n");
    w.whenGit("merge", `"$git" "$@"; kill -KILL $PPID; exit 0`);
    expect(w.join("api").ok).toBe(false);
    w.plainGit();
    expect(w.join("api").said).toContain("api was joined, so it isn't out any more");
    expect(readFileSync(w.copy("api", "api/build/of.txt"), "utf8")).toBe("ignored\n");
    asItWas(["Add api", "start"]);
  });

  it("a stop waits for git to be done, and one that ends git too leaves nothing", () => {
    built();
    w.whenGit("merge", "kill -TERM $PPID; sleep 0.3");
    expect(w.join("api").ok).toBe(true);
    asItWas(["Add api", "start"]);
    w.whenGit("merge", `cd '${w.clone}'; mkdir docs; echo how > docs/ui.md; exit 1`);
    expect(w.join("ui").said).toContain("Failed, and nothing was joined");
    asItWas(["Add api", "start"]);
    w.plainGit();
    expect(w.join("ui").ok).toBe(true);
  });

  it("copies that weren't all made are made anew", () => {
    w.whenGit("read-tree", `[ -d '${w.copy("ui")}' ] && kill -KILL $PPID`);
    expect(w.run("make", "api=api", "ui=ui").ok).toBe(false);
    w.plainGit();
    expect(w.left()).toContain("api");
    expect(w.join("api").said).toContain("there is no copy called api");
    built();
    expect(w.join("api").ok).toBe(true);
  });
});
