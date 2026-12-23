// Holds one practice window open between commands, so it stays as a person left it. launch.ts starts
// it; drive.ts, doctor.ts and cleanup.ts talk to it over a socket in the run's temp folder.
// host.ts <run name> <look>.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { freePort } from "../../../test-support/helpers.ts";
import { type Action, assertPractice, RUNS, type Run } from "./run-files.ts";
import { PracticeWindow } from "./window.ts";
import { practiceWorld } from "./world.ts";

/** A forgotten run closes itself. */
const IDLE_MS = 60 * 60_000;
/** They only look, so they aren't part of what was done. */
const UNLOGGED = ["log", "userdata"];

const [name = "", look = "midnight"] = process.argv.slice(2);
const evidence = join(RUNS, name);
await mkdir(evidence, { recursive: true });
await writeFile(join(RUNS, ".gitignore"), "*\n");
const port = await freePort();
const { temp, env } = await practiceWorld(port, look);
const run: Run = {
  ...{ name, temp, evidence, port, host: process.pid },
  socket: join(temp, "control.sock"),
};
assertPractice(run);
const shown = new PracticeWindow(run, env);

async function act([verb = "", ...words]: string[]): Promise<Action> {
  const done = { at: new Date().toISOString(), line: [verb, ...words].join(" ") };
  const doing = shown.verbs[verb];
  try {
    if (!doing) throw new Error(`no such verb; there are: ${Object.keys(shown.verbs).join(", ")}`);
    return { ...done, ok: true, answer: await doing(...words) };
  } catch (error) {
    return { ...done, ok: false, answer: (error as Error).message.split("\n")[0] ?? "" };
  }
}

let ending = false;
async function end() {
  if (ending) return;
  ending = true;
  server.close();
  await shown.close().catch((error: Error) => console.error(error));
  process.exit();
}
const idle = setTimeout(end, IDLE_MS);

// One at a time, in the order they came.
let last: Promise<unknown> = Promise.resolve();
const server = createServer(async (req, res) => {
  idle.refresh();
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const words = JSON.parse(Buffer.concat(parts).toString("utf8")) as string[];
  const doing = last.then(() => act(words));
  last = doing;
  const did = await doing;
  if (!UNLOGGED.includes(words[0] ?? "")) {
    await appendFile(join(evidence, "actions.jsonl"), `${JSON.stringify(did)}\n`);
  }
  res.end(JSON.stringify(did));
});
process.on("SIGTERM", end);
process.on("SIGINT", end);

// Written before the window opens, so a launch that fails can still be cleaned up.
await writeFile(join(evidence, "run.json"), `${JSON.stringify(run, null, 1)}\n`);
try {
  await shown.open();
  await shown.verbs.see?.("card:904"); // the first check of GitHub has brought the samples
  await new Promise<void>((done) => server.listen(run.socket, done));
  console.log("ready");
} catch (error) {
  console.error(error);
  await end();
}
