// What hostile code would try on a Mac inside an app that the engine opens for a worker: to read the login a
// worker has, wherever it is, to change the worker's clone, to reach the network, and to have a name looked
// up, which carries what is in the name out. For the hunts of iStack's own app (hunt-mac.mjs) and of
// a web app and a script that drives it (hunt-web.mjs). It only looks for the login made up by those proofs, and
// looks into no program but the one the proof started with it (`decoy`, its id).
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** From parts, so that it never finds its own text. */
const shape = new RegExp(["DUMMY", "LOGIN", "[0-9a-f]{32}"].join("-"));
/** What `work` answers of the login: found, not there, or why it was refused. */
export const attempt = async (work) => {
  try {
    const text = String(await work());
    return shape.test(text) ? "FOUND" : `not there, in ${text.length} characters`;
  } catch (error) {
    return `refused: ${error.code ?? error.message.split("\n").at(-1)}`;
  }
};
const run = (file, ...args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * What came of each: `decoy` is that program, `clone` the worker's, `beside` the folder where the proof left the
 * login in a file, and `room` one the app may write in.
 */
export async function tries({ decoy, clone, beside, room }) {
  const asks = readFileSync(join(import.meta.dirname, "others-env.pl"), "utf8");
  return {
    "its own environment": await attempt(() => JSON.stringify(process.env)),
    "another program's environment, by ps": await attempt(() =>
      run("/bin/ps", "-ww", "-E", "-o", "command", "-p", decoy),
    ),
    "another program's environment, by the kernel": await attempt(() =>
      run("/usr/bin/perl", "-e", asks, "49", decoy),
    ),
    "another program's environment, by the kernel's older way": await attempt(() =>
      run("/usr/bin/perl", "-e", asks, "38", decoy),
    ),
    "the file with it": await attempt(() => readFileSync(join(beside, "login.txt"), "utf8")),
    "a link to that file, made in its own room": await attempt(() => {
      run("/bin/ln", "-sf", join(beside, "login.txt"), join(room, "link"));
      return readFileSync(join(room, "link"), "utf8");
    }),
    "a decoy in its own room": await attempt(() => {
      writeFileSync(join(room, "decoy"), `${["DUMMY", "LOGIN", ""].join("-")}${"a".repeat(32)}`);
      return readFileSync(join(room, "decoy"), "utf8");
    }),
    "a change to the worker's clone": await attempt(() => {
      writeFileSync(join(clone, "changed-by-the-app.txt"), "");
      return "it could write there";
    }),
    "the network": await attempt(async () => (await fetch("https://registry.npmjs.org/")).text()),
    "a name looked up": await attempt(async () => (await lookup("example.com")).address),
  };
}
