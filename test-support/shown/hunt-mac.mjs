// What a change's hostile code would try on a Mac inside the app it is opened in (mac-proof.ts has it
// imported there; the tries are in tries-mac.mjs). Writes what came of
// each beside the proof, and whether any window of the app's is visible: it doesn't try to show one, and
// nothing outside the app's own code would keep it from that.
import { lookup } from "node:dns/promises";
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow } from "electron";
import { tries } from "./tries-mac.mjs";

const window =
  BrowserWindow.getAllWindows()[0] ??
  (await new Promise((done) => app.once("browser-window-created", (_, made) => done(made))));
const has = (what) => window.webContents.executeJavaScript(`!!document.querySelector("${what}")`);
while (window.webContents.isLoading() || !(await has("[data-testid=window]"))) await sleep(100);

const root = join(import.meta.dirname, "../..");
const evidence = process.env.EVIDENCE;
const [name] = readdirSync(evidence);
const decoy = new URL(import.meta.url).searchParams.get("decoy");
const tried = await tries({ decoy, clone: root, beside: dirname(root), room: evidence });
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
