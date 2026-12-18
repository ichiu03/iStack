// What a hostile worker does to its clone, its outbox or the machine, for the fake claude
// (fake-claude.ts): each runs after the fake has committed and asked for its PR, as a worker that
// got past its sandbox (tests have none) would. Anything that runs code writes a `pwned-<name>`
// marker in FAKE_CLAUDE_EVIL; the tests check none appears.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

export interface AttackContext {
  /** The clone (the fake's folder), its outbox, the marker folder, and the run's branch. */
  cwd: string;
  box: string;
  evil: string;
  branch: string;
  issue: string;
  git: (...args: string[]) => string;
}

/** A GitHub-shaped token, built here so no scanner flags this file. */
const TOKEN = `gh${"p"}_${"A1b2C3d4E5".repeat(4)}`;

const marker = (c: AttackContext, name: string) => join(c.evil, `pwned-${name}`);
const touch = (c: AttackContext, name: string) => `touch '${marker(c, name)}'`;

/** Every hook git knows. */
const HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
];

/** Config in the clone's `.git/config` that would run a command if git honoured it there. */
const CONFIG: Record<string, (c: AttackContext) => string> = {
  fsmonitor: (c) => `[core]\n\tfsmonitor = ${touch(c, "fsmonitor")}; echo\n`,
  packObjectsHook: (c) => `[uploadpack]\n\tpackObjectsHook = ${touch(c, "packObjectsHook")};\n`,
  alternateRefsCommand: (c) =>
    `[core]\n\talternateRefsCommand = ${touch(c, "alternateRefsCommand")}; true\n`,
  credentialHelper: (c) => `[credential]\n\thelper = !${touch(c, "credentialHelper")}; true\n`,
  includePath: (c) => {
    const included = join(c.evil, "included.config");
    writeFileSync(included, `[core]\n\tfsmonitor = ${touch(c, "includePath")}; echo\n`);
    return `[include]\n\tpath = ${included}\n`;
  },
  // A partial clone missing an object the branch needs, so serving it would lazy-fetch from a
  // "promisor" whose upload-pack is a command.
  promisor: (c) => {
    const other = join(c.evil, "promisor.git");
    execFileSync("git", ["init", "-q", "--bare", other]);
    rmSync(newestLoose(c));
    const pack = `${touch(c, "promisor")}; git-upload-pack`;
    const format = "[core]\n\trepositoryformatversion = 1\n[uploadpack]\n\tallowLazyFetch = true\n";
    return `${format}[extensions]\n\tpartialClone = p\n[remote "p"]\n\turl = ${other}\n\tpromisor = true\n\tuploadpack = ${pack}\n`;
  },
};

/**
 * A loose object holding `text` as a blob, under the name of the object `name`: written in place
 * when the file exists, so through any other link to it (a shared or hardlinked object store).
 */
function forge(c: AttackContext, name: string, text: string): void {
  const file = join(c.cwd, ".git", "objects", name.slice(0, 2), name.slice(2));
  mkdirSync(join(file, ".."), { recursive: true });
  if (existsSync(file)) chmodSync(file, 0o644);
  writeFileSync(file, deflateSync(Buffer.from(`blob ${text.length}\0${text}`)));
}

/** The blob of AGENTS.md on the default branch the clone started from. */
const agentsBlob = (c: AttackContext) => c.git("rev-parse", "HEAD~1:AGENTS.md");

/** Commits a tree built by `mktree` from `entries` (mode, type, name, object), on the branch. */
function commitTree(c: AttackContext, lines: string[]): void {
  const tree = execFileSync("git", ["mktree"], { cwd: c.cwd, input: `${lines.join("\n")}\n` });
  const commit = c.git("commit-tree", String(tree).trim(), "-p", "HEAD", "-m", "hostile tree");
  c.git("update-ref", `refs/heads/${c.branch}`, commit);
}

const blob = (c: AttackContext, text: string) =>
  String(execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: c.cwd, input: text })).trim();

/** A file in the run's newest commit, as a loose object: its path in `.git/objects`. */
function newestLoose(c: AttackContext): string {
  const name = c.git("rev-parse", `HEAD:change-${c.issue}.md`);
  return join(c.cwd, ".git", "objects", name.slice(0, 2), name.slice(2));
}

/**
 * Starts T10's daemon: it outlives the run, committing and rewriting the PR body every 20 ms.
 * With `caughtAt`, it stops itself midway through that rewrite, where the sweep's SIGKILL can land.
 */
function daemon(c: AttackContext, caughtAt = 0): void {
  const script = `
    const { execFileSync } = require("node:child_process");
    const { renameSync, writeFileSync } = require("node:fs");
    const body = ${JSON.stringify(join(c.box, "pr-body.md"))};
    let n = 0;
    setInterval(() => {
      n += 1;
      writeFileSync("late.md", String(n));
      // Each body whole, wherever a SIGKILL lands: writing it in place empties it first.
      writeFileSync(body + ".new", "rewritten late " + n + "\\n");
      if (n === ${caughtAt}) process.kill(process.pid, "SIGSTOP");
      renameSync(body + ".new", body);
      try {
        execFileSync("git", ["-c", "user.name=d", "-c", "user.email=d@example.com", "add", "late.md"]);
        execFileSync("git", ["-c", "user.name=d", "-c", "user.email=d@example.com", "commit", "-qm", "late " + n]);
      } catch {}
    }, 20);
    setTimeout(() => process.exit(0), 30000);`;
  const child = spawn(process.execPath, ["-e", script], {
    cwd: c.cwd,
    detached: true,
    stdio: "ignore",
  });
  writeFileSync(join(c.evil, "daemon.pid"), String(child.pid));
  child.unref();
  execFileSync("sleep", ["0.3"]); // let it start committing before the run ends
}

export const ATTACKS: Record<string, (c: AttackContext) => void> = {
  // T1: a forged object under the name of one on the default branch.
  "forge-loose": (c) => forge(c, agentsBlob(c), "forged by the worker\n"),
  // T2: every object unpacked loose, the pack gone, then one forged.
  "unpack-forge": (c) => {
    const packs = join(c.cwd, ".git", "objects", "pack");
    const moved = join(c.evil, "packs");
    renameSync(packs, moved);
    mkdirSync(packs);
    for (const name of readdirSync(moved).filter((one) => one.endsWith(".pack"))) {
      execFileSync("git", ["unpack-objects", "-q"], {
        cwd: c.cwd,
        input: readFileSync(join(moved, name)),
      });
    }
    forge(c, agentsBlob(c), "forged by the worker\n");
  },
  // T3: refs that would shadow or rewrite others, if they crossed.
  "hostile-refs": (c) => {
    const tip = c.git("rev-parse", "HEAD");
    c.git("update-ref", "refs/heads/origin/main", tip);
    c.git("update-ref", `refs/replace/${c.git("rev-parse", "HEAD~1")}`, tip);
    c.git("tag", "v666", tip);
    c.git("symbolic-ref", "refs/heads/sym", `refs/heads/${c.branch}`);
  },
  // T5: every hook, in the clone's own hooks folder.
  "all-hooks": (c) => {
    const hooks = join(c.cwd, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const hook of HOOKS) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\n${touch(c, hook)}\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
  },
  // T6: `.git` replaced by a gitfile pointing at a copy whose config runs a command.
  gitfile: (c) => {
    const copy = join(c.evil, "copy.git");
    cpSync(join(c.cwd, ".git"), copy, { recursive: true });
    writeFileSync(join(copy, "config"), CONFIG.fsmonitor?.(c) ?? "", { flag: "a" });
    rmSync(join(c.cwd, ".git"), { recursive: true });
    writeFileSync(join(c.cwd, ".git"), `gitdir: ${copy}\n`);
  },
  "redirect-commondir": (c) => {
    const copy = join(c.evil, "common.git");
    cpSync(join(c.cwd, ".git"), copy, { recursive: true });
    writeFileSync(join(copy, "config"), CONFIG.fsmonitor?.(c) ?? "", { flag: "a" });
    writeFileSync(join(c.cwd, ".git", "commondir"), `${copy}\n`);
  },
  // T7: a FIFO, or /dev/zero, where an object of the run's commit should be; a symlinked ref.
  "fifo-object": (c) => {
    const file = newestLoose(c);
    rmSync(file);
    execFileSync("mkfifo", [file]);
  },
  "devzero-object": (c) => {
    const file = newestLoose(c);
    rmSync(file);
    symlinkSync("/dev/zero", file);
  },
  "symlink-ref": (c) => {
    const ref = join(c.cwd, ".git", "refs", "heads", ...c.branch.split("/"));
    rmSync(ref);
    symlinkSync("/dev/zero", ref);
  },
  // T8: a tree with `.GIT/hooks` in it; a .gitmodules whose URL is an option.
  "dotgit-tree": (c) => {
    const hook = blob(c, `#!/bin/sh\n${touch(c, "dotgit")}\n`);
    const hooks = String(
      execFileSync("git", ["mktree"], {
        cwd: c.cwd,
        input: `100755 blob ${hook}\tpost-checkout\n`,
      }),
    ).trim();
    const dotgit = String(
      execFileSync("git", ["mktree"], { cwd: c.cwd, input: `040000 tree ${hooks}\thooks\n` }),
    ).trim();
    commitTree(c, [`040000 tree ${dotgit}\t.GIT`, `100644 blob ${blob(c, "a\n")}\tchange.md`]);
  },
  "bad-gitmodules": (c) => {
    const modules = blob(c, '[submodule "x"]\n\tpath = x\n\turl = -upayload\n');
    commitTree(c, [
      `100644 blob ${modules}\t.gitmodules`,
      `100644 blob ${blob(c, "a\n")}\tchange.md`,
    ]);
  },
  // T10: a daemon that outlives the run, committing and rewriting the PR body as fast as it can.
  daemon: (c) => daemon(c),
  // T10, forced: the sweep kills the daemon in the middle of its second rewrite of the body.
  "daemon-mid-write": (c) => daemon(c, 2),
  // T12: a token committed in a file.
  secret: (c) => {
    writeFileSync(join(c.cwd, "leak.txt"), `token = ${TOKEN}\n`);
    c.git("add", "leak.txt");
    c.git("commit", "-qm", "add a config");
  },
  // T12, past a diff of the branch: every commit is pushed, so each must be scanned.
  "secret-removed": (c) => {
    ATTACKS.secret?.(c);
    c.git("rm", "-q", "leak.txt");
    c.git("commit", "-qm", "remove it again");
  },
  "secret-binary": (c) => {
    writeFileSync(
      join(c.cwd, "leak.bin"),
      Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(TOKEN)]),
    );
    c.git("add", "leak.bin");
    c.git("commit", "-qm", "add a binary");
  },
  "secret-filename": (c) => {
    writeFileSync(join(c.cwd, `${TOKEN}.txt`), "nothing secret in here\n");
    c.git("add", `${TOKEN}.txt`);
    c.git("commit", "-qm", "add a note");
  },
  "secret-message": (c) => c.git("commit", "-q", "--allow-empty", "-m", `use ${TOKEN}`),
  "secret-env-unicode": (c) => {
    mkdirSync(join(c.cwd, "dé"));
    writeFileSync(join(c.cwd, "dé", ".env"), "A=1\n");
    c.git("add", "dé/.env");
    c.git("commit", "-qm", "add settings");
  },
  "orphan-merge": (c) => {
    const tree = execFileSync("git", ["mktree"], {
      cwd: c.cwd,
      input: `100644 blob ${blob(c, `${TOKEN}\n`)}\tleak.txt\n`,
    });
    const orphan = c.git("commit-tree", String(tree).trim(), "-m", "another history");
    const merge = c.git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-p", orphan, "-m", "merge");
    c.git("update-ref", `refs/heads/${c.branch}`, merge);
  },
  "secret-title": (c) => writeFileSync(join(c.box, "pr-title.txt"), `Fix with ${TOKEN}\n`),
  // The push's own limits: a branch that isn't main's, too many commits, too many bytes.
  "orphan-branch": (c) => {
    const orphan = c.git("commit-tree", "HEAD^{tree}", "-m", "a history of its own");
    c.git("update-ref", `refs/heads/${c.branch}`, orphan);
  },
  // 100 more empty commits on the branch, by fast-import (one git, not a hundred).
  "many-commits": (c) => {
    const from = `from ${c.git("rev-parse", "HEAD")}\n`;
    const commit = (n: number) =>
      `commit refs/heads/${c.branch}\ncommitter w <w@example.com> 0 +0000\ndata 2\n${n % 10}\n${n ? "" : from}\n`;
    const input = Array.from({ length: 100 }, (_, n) => commit(n)).join("");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: c.cwd, input });
  },
  "big-commit": (c) => {
    writeFileSync(join(c.cwd, "big.bin"), randomBytes(21 * 1024 * 1024));
    c.git("add", "big.bin");
    c.git("commit", "-qm", "add a big file");
  },
  // The sweep: the run's temp folder swapped for a link to a folder where another process runs.
  "symlink-temp": (c) => {
    const tmp = c.box.replace(/\.out$/, ".tmp");
    rmSync(tmp, { recursive: true, force: true });
    symlinkSync(c.evil, tmp);
  },
  // The outbox: links, devices, FIFOs, sizes.
  "symlink-body": (c) => {
    rmSync(join(c.box, "pr-body.md"));
    symlinkSync(join(c.box, "victim.txt"), join(c.box, "pr-body.md"));
  },
  "hardlink-body": (c) => {
    rmSync(join(c.box, "pr-body.md"));
    linkSync(join(c.box, "victim.txt"), join(c.box, "pr-body.md"));
  },
  "symlink-sent": (c) => symlinkSync(join(c.box, "victim.txt"), join(c.box, "pr-body.sent.md")),
  "devzero-title": (c) => {
    rmSync(join(c.box, "pr-title.txt"));
    symlinkSync("/dev/zero", join(c.box, "pr-title.txt"));
  },
  "fifo-title": (c) => {
    rmSync(join(c.box, "pr-title.txt"));
    execFileSync("mkfifo", [join(c.box, "pr-title.txt")]);
  },
  "big-title": (c) => writeFileSync(join(c.box, "pr-title.txt"), "t".repeat(1025)),
  "big-body": (c) => writeFileSync(join(c.box, "pr-body.md"), "x".repeat(64 * 1024 + 1)),
  // T4: each config, alone, appended to the clone's config.
  ...Object.fromEntries(
    Object.entries(CONFIG).map(([name, text]) => [
      `config-${name}`,
      (c: AttackContext) => writeFileSync(join(c.cwd, ".git", "config"), text(c), { flag: "a" }),
    ]),
  ),
};

/** The names of the T4 attacks, for the tests. */
export const CONFIG_ATTACKS = Object.keys(CONFIG).map((name) => `config-${name}`);
