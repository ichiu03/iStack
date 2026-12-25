// git as the engine finds it on its PATH, which goes wrong when a test says so: as a full disk has it, or with
// something done right after one of its calls. All else is the real git.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Puts it in `bin`. A pattern is of the call's arguments, as `grep` takes one. */
export function faultyGit(bin: string) {
  const [fails, once, after, then] = ["fails", "once", "after", "then"].map((name) =>
    join(bin, `git-${name}`),
  ) as [string, string, string, string];
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const script = `#!/bin/sh
is() { [ -s "$1" ] && printf '%s' "$args" | grep -q -- "$(cat "$1")"; }
args=$*
if is '${fails}'; then
  if [ -e '${once}' ]; then rm '${once}' '${fails}'; fi
  echo 'fatal: unable to write file: No space left on device' >&2
  exit 128
fi
'${real}' "$@"
code=$?
if is '${after}'; then rm '${after}'; sh '${then}'; fi
exit $code
`;
  writeFileSync(join(bin, "git"), script, { mode: 0o755 });
  return {
    /** Every call like this fails, until `works`. */
    fails: (pattern: string) => writeFileSync(fails, pattern),
    /** The first such call does, and no other. */
    failsOnce(pattern: string) {
      writeFileSync(once, "");
      writeFileSync(fails, pattern);
    },
    works: () => rmSync(fails, { force: true }),
    /** Runs this shell script once, right after the first call like this. */
    after(pattern: string, script: string) {
      writeFileSync(then, script);
      writeFileSync(after, pattern);
    },
  };
}
