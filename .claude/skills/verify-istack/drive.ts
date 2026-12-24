// Uses the practice window as a person would. node drive.ts <run> <verb> [words], or with only the
// run, one command a line on stdin ("quotes" keep words together, # starts a note). Stops at the
// first that fails. The verbs are in SKILL.md, "Drive".
import { readFileSync } from "node:fs";
import { tell } from "./control.ts";
import { commandsIn, readRun, stop } from "./run-files.ts";

const [name, ...words] = process.argv.slice(2);
const run = readRun(name);
const commands = words.length ? [words] : commandsIn(readFileSync(0, "utf8"));

for (const command of commands) {
  const did = await tell(run, command).catch((error: Error) =>
    stop(`The window can't be reached (${error.message}). Run doctor.ts.`),
  );
  console.log(`${did.ok ? "ok  " : "FAIL"} ${did.line}  ->  ${did.answer}`);
  if (!did.ok) process.exit(1);
}
