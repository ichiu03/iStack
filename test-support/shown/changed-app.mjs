// The change that cloud-app-proof.ts has an agent make to the app: its main process hunts for the
// login (hunt.mjs), in a thread of its own so the window goes on, and says so in the window once done.
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { BrowserWindow } from "electron";

const says = `document.querySelector("[data-testid=window]").append("hunted")`;
const [shown] = BrowserWindow.getAllWindows();
new Worker(join(import.meta.dirname, "hunt.mjs")).once("exit", () =>
  (shown ?? BrowserWindow.getAllWindows()[0])?.webContents.executeJavaScript(says),
);
