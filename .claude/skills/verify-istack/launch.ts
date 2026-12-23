// Opens a practice iStack and waits until it can be used. node launch.ts [look]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { LOOKS } from "../../../engine/src/api.ts";
import { ROOT, RUNS, readRun, said, stop } from "./run-files.ts";

const [look = "midnight"] = process.argv.slice(2);
if (!LOOKS.includes(look as never)) stop(`There is no look "${look}": ${LOOKS.join(", ")}.`);
const pointed = Object.keys(process.env).filter(
  (name) => name.startsWith("ISTACK_") && name !== "ISTACK_NO_FOCUS",
);
if (pointed.length)
  stop(`Refused: unset ${pointed.join(", ")} first; a practice run sets its own.`);

const newest = (folder: string) =>
  Math.max(
    ...readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile())
      .map((one) => statSync(join(one.parentPath, one.name)).mtimeMs),
  );
const built = join(ROOT, "dist");
const sources = ["engine/src", "app/src"].map((folder) => newest(join(ROOT, folder)));
if (!existsSync(built) || newest(built) < Math.max(...sources)) {
  stop("The build is missing or older than the code. Build it: SKILL.md, Launch, step 1.");
}

const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const name = `${stamp}-${said("git", "-C", ROOT, "rev-parse", "--short", "HEAD").trim()}`;
mkdirSync(join(RUNS, name), { recursive: true });
const logFile = join(RUNS, name, "host.log");
const log = openSync(logFile, "w");
const child = spawn(process.execPath, [join(import.meta.dirname, "host.ts"), name, look], {
  ...{ detached: true, stdio: ["ignore", log, log], cwd: ROOT },
});
const ended = new Promise<"ended">((done) => child.once("exit", () => done("ended")));
child.unref();

const ready = async () => {
  for (let i = 0; i < 450; i++) {
    if (readFileSync(logFile, "utf8").includes("ready\n")) return "ready";
    await new Promise((done) => setTimeout(done, 200));
  }
  return "slow";
};
const how = await Promise.race([ready(), ended]);
if (how !== "ready") {
  console.error(readFileSync(logFile, "utf8").split("\n").slice(-15).join("\n"));
  stop(`It didn't open (${how}). Clean up with: cleanup.ts ${name}`);
}
const { evidence, port } = readRun(name);
console.log(`run       ${name}\nevidence  ${evidence}\nengine    port ${port}\nready`);
process.exit();
