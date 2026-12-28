// The window's fake `gh` (window-gh-cli.ts) with the pretend GitHub's machines (cloud-github.ts) beside
// it, as a command. A file `off` in the hub's folder is a repo without the cloud's workflow, or whose runs
// this login may not touch.
// cloud-gh-cli.ts <the hub, as JSON> <the gh for everything else> <gh args>.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Gh } from "../engine/src/gh.ts";
import { type CloudHub, cloudGithub } from "./cloud-github.ts";

/** Puts it before the `gh` in `bin`. */
export async function cloudGhBin(bin: string, hub: CloudHub): Promise<void> {
  await mkdir(hub.dir);
  await rename(join(bin, "gh"), join(bin, "gh-window"));
  const parts = [process.execPath, import.meta.filename, JSON.stringify(hub)];
  const command = [...parts, join(bin, "gh-window")].map((part) => `'${part}'`).join(" ");
  await writeFile(join(bin, "gh"), `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o755 });
}

if (import.meta.main) {
  const [hubText = "", window = "", ...args] = process.argv.slice(2);
  const hub = JSON.parse(hubText) as CloudHub;
  const rest: Gh = async (call) => {
    const limits = { maxBuffer: 64 * 1024 * 1024 };
    return (await promisify(execFile)(window, call, limits)).stdout;
  };
  const off = existsSync(join(hub.dir, "off")) && /\/(?:actions|contents)\//.test(args.join(" "));
  try {
    if (off) throw Object.assign(new Error(), { stderr: "gh: Not Found (HTTP 404)" });
    process.stdout.write(await cloudGithub(hub, rest)(args));
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string };
    console.error(stderr || message);
    process.exitCode = 1;
  }
}
