// Something that can't be deleted, for the tests of deleting.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Has `unlink` and `rmdir` refuse what is in the folder with this number, and that folder, while `key` is there. */
const refuses = (ino: string, key: string) => `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const isIt = (path) => String(fs.lstatSync(path, { bigint: true }).ino) === "${ino}";
for (const name of ["unlinkSync", "rmdirSync"]) {
  const real = fs[name];
  fs[name] = (path) => {
    if (fs.existsSync(${JSON.stringify(key)}) && (isIt(".") || isIt(path)))
      throw Object.assign(new Error(\`EPERM: operation not permitted, \${name}\`), { code: "EPERM" });
    return real(path);
  };
}
syncBuiltinESMExports();
`;

/**
 * Makes what is in a folder impossible to delete; answers what undoes it, wherever it is now. For root on
 * Linux with the flag only root may take away. A folder's owner has nothing iStack doesn't undo, so there the
 * node this test runs its programs with, as `delete.ts` does, refuses it.
 */
export function lock(dir: string): (now?: string) => void {
  if (process.platform === "linux" && process.getuid?.() === 0) {
    execFileSync("chattr", ["+i", dir]);
    return (now = dir) => void execFileSync("chattr", ["-i", now]);
  }
  const own = mkdtempSync(join(tmpdir(), "lock-"));
  const [node, first, real] = [join(own, "node"), join(own, "first.mjs"), process.execPath];
  writeFileSync(first, refuses(String(statSync(dir, { bigint: true }).ino), first));
  const run = `#!/bin/sh\nexec '${real}' --import '${pathToFileURL(first)}' "$@"\n`;
  writeFileSync(node, run, { mode: 0o755 });
  process.execPath = node;
  return () => {
    process.execPath = real;
    rmSync(own, { recursive: true });
  };
}
