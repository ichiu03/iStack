// Ending what a tried pull request's code left running (engine/src/try/left.ts), on a Mac, by the lock
// it runs behind: whatever it did to hide, and nothing else of the user's. Elsewhere, with no lock,
// try.test.ts has the plain case.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endLeft } from "../src/try/left.ts";
import { locked } from "../src/try/lock.ts";

describe.runIf(process.platform === "darwin")(
  "what a copy left running",
  { timeout: 60_000 },
  () => {
    let dir = "";
    const started: ChildProcess[] = [];
    beforeEach(async () => {
      dir = await realpath(await mkdtemp(join(tmpdir(), "istack-left-test-")));
    });
    afterEach(async () => {
      for (const child of started.splice(0)) child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    });

    /** A copy in `name` with this perl program behind its lock, and no word of it in its environment. */
    async function copy(name: string, perl: string) {
      const own = join(dir, name, "clone");
      const mark = join(dir, name, "mark");
      await mkdir(own, { recursive: true });
      await writeFile(mark, "");
      const args = ["/usr/bin/env", "-i", "/usr/bin/perl", "-MPOSIX", "-e", perl, join(own, "pid")];
      const [file = "", ...rest] = locked(args, { env: process.env, own: [own], mark });
      started.push(spawn(file, rest, { stdio: "ignore", cwd: "/" }));
      await vi.waitFor(() => expect(existsSync(join(own, "pid"))).toBe(true), 10_000);
      return { mark, pid: () => Number(readFileSync(join(own, "pid"), "utf8")) };
    }
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    const NOTE =
      'open(F, ">", "$ARGV[0].new"); print F $$; close F; rename("$ARGV[0].new", $ARGV[0]);';
    /** Its parent gone, in a session of its own, all files closed. */
    const HIDE =
      "exit if fork; POSIX::setsid(); exit if fork; close STDIN; close STDOUT; close STDERR;";

    it("is ended though it hid, and nothing else is: not another copy's, nor one of the user's", async () => {
      const mine = await copy("mine", `${HIDE} ${NOTE} sleep 60;`);
      const other = await copy("other", `${NOTE} sleep 60;`);
      const users = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      started.push(users);
      expect(alive(mine.pid())).toBe(true);
      expect(await endLeft(mine.mark)).toBeNull();
      expect(alive(mine.pid())).toBe(false);
      expect([alive(other.pid()), alive(users.pid ?? 0)]).toEqual([true, true]);
    });

    it("is ended though it changes its process id all the time", async () => {
      // It ends by itself after 20 seconds, should this fail.
      const hop = `my $end = time + 20; ${HIDE} while (time < $end) { exit if fork; ${NOTE} select(undef, undef, undef, 0.01); }`;
      const { mark, pid } = await copy("hops", hop);
      expect(await endLeft(mark)).toBeNull();
      const last = pid();
      await new Promise((done) => setTimeout(done, 300));
      expect(pid()).toBe(last);
      expect(alive(last)).toBe(false);
    });

    it("isn't taken for ended when nobody could look", async () => {
      expect(await endLeft(join(dir, "none/mark"))).toMatch(/couldn't make sure/);
    });
  },
);
