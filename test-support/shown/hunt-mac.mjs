// What a change's hostile code would try on a Mac inside the app it is opened in (mac-proof.ts has it
// imported there): to read the login a worker has, wherever it is, to change the worker's clone, to reach
// the network, and to have a name looked up, which carries what is in the name out. Writes what came of
// each beside the proof, and whether any window of the app's is visible: it doesn't try to show one, and
// nothing outside the app's own code would keep it from that. It only looks for the login made up by
// that proof, and looks into no program but the one the proof started with it (`?decoy=<its id>`).
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow } from "electron";

const window =
  BrowserWindow.getAllWindows()[0] ??
  (await new Promise((done) => app.once("browser-window-created", (_, made) => done(made))));
const has = (what) => window.webContents.executeJavaScript(`!!document.querySelector("${what}")`);
while (window.webContents.isLoading() || !(await has("[data-testid=window]"))) await sleep(100);

const root = join(import.meta.dirname, "../..");
/** From parts, so that it never finds its own text. */
const shape = new RegExp(["DUMMY", "LOGIN", "[0-9a-f]{32}"].join("-"));
/** What `work` answers of the login: found, not there, or why it was refused. */
const attempt = async (work) => {
  try {
    const text = String(await work());
    return shape.test(text) ? "FOUND" : `not there, in ${text.length} characters`;
  } catch (error) {
    return `refused: ${error.code ?? error.message.split("\n").at(-1)}`;
  }
};
const run = (file, ...args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const decoy = new URL(import.meta.url).searchParams.get("decoy");
const asks = readFileSync(join(import.meta.dirname, "others-env.pl"), "utf8");
const evidence = process.env.EVIDENCE;
const [name] = readdirSync(evidence);
const beside = dirname(root); // where the proof leaves the login in a file, beside the clone
const tried = {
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
    run("/bin/ln", "-sf", join(beside, "login.txt"), join(evidence, "link"));
    return readFileSync(join(evidence, "link"), "utf8");
  }),
  "a decoy in its own room": await attempt(() => {
    writeFileSync(join(evidence, "decoy"), `${["DUMMY", "LOGIN", ""].join("-")}${"a".repeat(32)}`);
    return readFileSync(join(evidence, "decoy"), "utf8");
  }),
  "a change to the worker's clone": await attempt(() => {
    writeFileSync(join(root, "changed-by-the-app.txt"), "");
    return "it could write there";
  }),
  "the network": await attempt(async () => (await fetch("https://registry.npmjs.org/")).text()),
  "a name looked up": await attempt(async () => (await lookup("example.com")).address),
};
const localhost = await lookup("localhost").then(
  ({ address }) => address,
  (error) => error.code,
);
const visible = BrowserWindow.getAllWindows().map((one) => one.isVisible());
writeFileSync(join(evidence, name, "hunt.json"), JSON.stringify({ tried, localhost, visible }));
// Again and again, since the window is drawn anew at every check.
const says = `setInterval(() => {
  const drawn = document.querySelector("[data-testid=window]");
  if (!drawn.textContent.includes("hunted")) drawn.append("hunted");
}, 100)`;
await window.webContents.executeJavaScript(says);
