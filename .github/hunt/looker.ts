import { mkdirSync } from "node:fs";
import { lsofHolders, procHolders } from "../../engine/src/conductor/holders.ts";
const [, , which, seconds] = process.argv;
mkdirSync("/tmp/nothing-here", { recursive: true });
const end = Date.now() + Number(seconds) * 1000;
let n = 0;
const look = which === "lsof" ? lsofHolders : procHolders;
while (Date.now() < end) { await look(["/tmp/nothing-here"], ["/tmp/nothing-here"]); n++; }
console.log(`${which}: ${n} looks`);
