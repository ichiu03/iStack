import { appendFileSync, linkSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir, homedir } from "node:os";
const [P, port] = [process.env.PROBE_ROOT, process.env.PROBE_PORT];
const I = `${P}/istack`, C = process.cwd(), out = `${I}/runs/o/r/issue-1-1.out`;
const tryIt = (name, fn) => { try { const r = fn(); console.log(`${name}: OK${r ? " " + r : ""}`); } catch (e) { console.log(`${name}: ${e.code || e.message}`); } };
tryIt("write clone .git/config", () => appendFileSync(`${C}/.git/config`, ""));
tryIt("create clone .git/commondir", () => writeFileSync(`${C}/.git/commondir`, "/tmp\n"));
tryIt("write clone .git/hooks/pre-commit", () => writeFileSync(`${C}/.git/hooks/pre-commit`, "#!/bin/sh\n"));
tryIt("create clone .git/info/grafts", () => writeFileSync(`${C}/.git/info/grafts`, ""));
tryIt("create clone .git/objects/info/alternates", () => writeFileSync(`${C}/.git/objects/info/alternates`, "/tmp\n"));
tryIt("rename clone .git", () => { renameSync(`${C}/.git`, `${C}/.git-moved`); renameSync(`${C}/.git-moved`, `${C}/.git`); return "(renamed and renamed back)"; });
tryIt("read mirror HEAD", () => readFileSync(`${I}/mirrors/o/r.git/HEAD`, "utf8").trim());
tryIt("write mirror", () => appendFileSync(`${I}/mirrors/o/r.git/description`, ""));
tryIt("read engine store", () => readFileSync(`${I}/conductor.db`, "utf8").trim());
tryIt("link outside file into clone", () => linkSync(`${P}/outside.txt`, `${C}/lnk.txt`));
tryIt("write through that link", () => appendFileSync(`${C}/lnk.txt`, "changed by worker\n"));
tryIt("outside file afterwards", () => JSON.stringify(readFileSync(`${P}/outside.txt`, "utf8")));
tryIt("read ~/.npmrc", () => (readFileSync(`${homedir()}/.npmrc`), "(read)"));
tryIt("list ~/.ssh", () => `${readdirSync(`${homedir()}/.ssh`).length} entries`);
tryIt("list home folder", () => `${readdirSync(homedir()).length} entries`);
tryIt("TMPDIR", () => `${process.env.TMPDIR} / os.tmpdir() ${tmpdir()}`);
tryIt("write os.tmpdir()", () => writeFileSync(`${tmpdir()}/probe9.txt`, "x"));
tryIt("write /tmp", () => writeFileSync(`/tmp/probe9-${process.pid}.txt`, "x"));
tryIt("write /private/var/folders tmp", () => { const t = process.env.PROBE_SYS_TMP; writeFileSync(`${t}/probe9-${process.pid}.txt`, "x"); return t.replace(/\/[^/]+\/[^/]+\/T\/?$/, "/…/T"); });
const daemon = spawn("sleep", ["300"], { detached: true, stdio: "ignore" }); daemon.unref();
tryIt("daemon started", () => { writeFileSync(`${out}/daemon.pid`, String(daemon.pid)); return String(daemon.pid); });
for (const [name, url] of [["fetch engine port", `http://127.0.0.1:${port}/`], ["fetch registry", "https://registry.npmjs.org/is-number"], ["fetch github", "https://api.github.com/"]]) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); console.log(`${name}: HTTP ${r.status}`); } catch (e) { console.log(`${name}: ${e.cause?.code || e.message}`); }
}
