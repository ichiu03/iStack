// A trial: what looks like a token in anything this user may read, as hashes alone.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
const hits = new Map();
let [read, shut] = [0, 0];
const look = (path) => {
  let file;
  try { file = openSync(path, "r"); } catch { shut += 1; return; }
  try {
    const bytes = Buffer.alloc(4e6);
    const text = bytes.subarray(0, readSync(file, bytes)).toString("latin1");
    read += 1;
    for (const [token] of text.matchAll(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g))
      hits.set(createHash("sha256").update(token).digest("hex"), path);
  } catch { shut += 1; } finally { closeSync(file); }
};
const walk = (dir) => {
  let all = [];
  try { all = readdirSync(dir); } catch { shut += 1; return; }
  for (const name of all) {
    const path = `${dir}/${name}`;
    try {
      const at = lstatSync(path);
      if (at.isDirectory()) walk(path); else if (at.isFile()) look(path);
    } catch { shut += 1; }
  }
};
for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
  for (const what of ["environ", "cmdline"]) look(`/proc/${pid}/${what}`);
for (const dir of ["/home", "/tmp", "/var/tmp", "/run", "/var/log", "/opt/actions-runner", "/etc"]) walk(dir);
for (const [hash, path] of hits) console.log(hash, path);
console.log(`read ${read}, shut ${shut}`);
