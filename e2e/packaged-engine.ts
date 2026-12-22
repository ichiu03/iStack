// Runs the engine inside the packaged app ISTACK_APP names, as the app does: on the app's own binary
// as Node, since plain Node can't read app.asar. It takes this process's place, so whoever started
// this one stops the engine by stopping it.
import { resolve } from "node:path";

const { ISTACK_APP = "" } = process.env;
const binary = resolve(ISTACK_APP, "Contents/MacOS/iStack");
const main = resolve(ISTACK_APP, "Contents/Resources/app.asar/dist/engine/src/main.js");
process.execve?.(binary, [binary, main], { ...process.env, ELECTRON_RUN_AS_NODE: "1" });
