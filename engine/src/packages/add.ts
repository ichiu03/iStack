// Asks iStack to add packages to the clone, and waits for what came of it. An agent runs a copy of this file
// (conductor/package-desk.ts), since pnpm itself can't run in its sandbox.
//
//   node add.ts <name>[@<version or range>] ... [--dev] [--in <folder of its package.json>]
//   node add.ts --wait <ask>
//
// It only passes on what it was told: the engine reads the ask as data, and decides.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const USAGE = `Usage: node ${import.meta.filename} <name>[@<version>] ... [--dev] [--in <folder of its package.json>]`;

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

/** Where the asks and the answers go, and how long one command waits: less than an agent's may take. */
const { asks, answers, waitMs } = JSON.parse(
  readFileSync(join(import.meta.dirname, "places.json"), "utf8"),
) as { asks: string; answers: string; waitMs: number };

const text = { type: "string" } as const;
const options = { dev: { type: "boolean" }, in: text, wait: text } as const;

function words() {
  try {
    return parseArgs({ options, allowPositionals: true });
  } catch (error) {
    stop(`${(error as Error).message}\n${USAGE}`);
  }
}

/** Leaves the ask, whole or not at all; answers its name. */
function ask(add: string[], dev: boolean, folder: string): string {
  const id = randomUUID();
  mkdirSync(asks, { recursive: true });
  const partial = join(asks, `.${id}`);
  const place = folder.replace(/^\.\/+|^\.$|\/+$/g, "");
  writeFileSync(partial, JSON.stringify({ add, dev, in: place }));
  renameSync(partial, join(asks, `${id}.json`));
  return id;
}

const { values, positionals } = words();
if (!values.wait && !positionals.length) stop(USAGE);
const id = values.wait ?? ask(positionals, values.dev ?? false, values.in ?? "");
if (!/^[a-z0-9-]{1,80}$/.test(id)) stop(USAGE);

const answer = join(answers, `${id}.json`);
const until = Date.now() + waitMs;
while (!existsSync(answer)) {
  if (Date.now() > until)
    stop(
      `iStack is still at it. To wait for what comes of it: node ${import.meta.filename} --wait ${id}`,
    );
  await sleep(200);
}
const { ok, said } = JSON.parse(readFileSync(answer, "utf8")) as { ok: boolean; said: string };
console.log(said);
process.exitCode = ok ? 0 : 1;
