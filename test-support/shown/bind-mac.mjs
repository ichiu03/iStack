// Temporary: which way of writing "its own port only" the Mac's sandbox takes on every port, and whether the
// lock as it is keeps the engine's port shut on every port.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { lockProfile } from "../../engine/src/try/lock.ts";

const room = realpathSync(mkdtempSync(join(homedir(), "bind-")));
const random = (from, to) => from + Math.floor(Math.random() * (to - from));
const some = (n, from, to) => Array.from({ length: n }, () => random(from, to));
const PORTS = [
  3000, 5173, 8080, 4100, 25_636, 49_360, 22_632, 63_356, 53_726, 32_400, 32_612, 31_531,
].concat(
  [62_552, 58_774, 64_641, 32_768, 23_843, 53_648],
  some(50, 20_000, 32_767),
  some(30, 49_152, 65_000),
);
const code = `
const { createServer, connect } = require("node:net");
const [port, other, room] = process.argv.slice(1);
const opens = (host, port) => new Promise((done) => {
  const server = createServer().once("error", (error) => done(error.code));
  server.listen(port, host, () => server.close(() => done("ok")));
});
const reaches = (...to) => new Promise((done) => {
  connect(...to).once("connect", function () { this.destroy(); done("ok"); }).once("error", (error) => done(error.code));
});
(async () => {
  const said = [await opens("127.0.0.1", +port), await opens("::", +port)];
  said.push(await reaches(+port, "127.0.0.1"), await reaches(+port, "::1"), await opens("127.0.0.1", 0), await reaches(+other, "127.0.0.1"));
  const own = createServer().once("error", () => {}).listen(room + "/s");
  await new Promise((done) => own.once("listening", done).once("error", done));
  said.push(await reaches(room + "/s"), await reaches("/private/var/run/mDNSResponder"));
  own.close();
  console.log(said.join(" "));
})()`;
const listen = async (port, host) => {
  const server = createServer((socket) => socket.destroy());
  server.listen(port, host);
  await Promise.race([once(server, "listening"), once(server, "error")]).catch(() => {});
  return server;
};
const outside = await listen(0, "127.0.0.1");
const lock = (more, engine = 4) =>
  lockProfile({ env: { ...process.env, ISTACK_ENGINE_PORT: `${engine}` }, own: [room], ...more });
const today = '(allow network-outbound (remote ip "localhost:*"))';
const all = '(deny network-outbound (remote ip "*:*"))';
/** The lock with other words for what it reaches and opens, in place of today's two lines. */
const words =
  (...lines) =>
  (p) => {
    const profile = lock({ local: true });
    if (!profile.includes(today) || !profile.includes(all))
      throw new Error("the lock says something else");
    return profile
      .replace(`${all}\n`, "")
      .replace(today, lines.map((line) => line.replaceAll("PORT", p)).join("\n"));
  };
const own = `(allow network-outbound (subpath "${room}"))`;
const BIND = '(deny network-bind (require-not (local ip "localhost:PORT")))';
const REACH = '(deny network-outbound (require-not (remote ip "localhost:PORT")))';
const ways = {
  "TODAY, the engine's port": (p) => lock({}, p),
  "TODAY local, the engine's port": (p) => lock({ local: true }, p),
  "as written now (only)": (p) => lock({ local: true, only: p }),
  "both require-not": words(REACH, own, BIND),
  "both deny all, allow": words(
    "(deny network-outbound)",
    '(allow network-outbound (remote ip "localhost:PORT"))',
    own,
    "(deny network-bind)",
    '(allow network-bind (local ip "localhost:PORT"))',
  ),
  "both tcp": words(
    all,
    '(allow network-outbound (remote tcp "localhost:PORT"))',
    '(deny network-bind (local ip "*:*"))',
    '(allow network-bind (local tcp "localhost:PORT"))',
  ),
  "require-not tcp": words(
    '(deny network-outbound (require-not (remote tcp "localhost:PORT")))',
    own,
    '(deny network-bind (require-not (local tcp "localhost:PORT")))',
  ),
};
console.log(
  "= opens own on 127.0.0.1 and ::, reaches it there and on ::1, opens any, reaches another's, own socket, a system's",
);
for (const [name, profileOf] of Object.entries(ways)) {
  const came = {};
  for (const port of PORTS) {
    // For what it reaches a server is there: the engine's, or the app's own.
    const servers = [];
    const args = [
      "-p",
      profileOf(port),
      process.execPath,
      "-e",
      code,
      port,
      outside.address().port,
      room,
    ].map(String);
    const first = spawnSync("/usr/bin/sandbox-exec", args, { encoding: "utf8" });
    servers.push(await listen(port, "127.0.0.1"), await listen(port, "::1"));
    const { stdout, stderr } = await new Promise((done) => {
      import("node:child_process").then(({ execFile }) =>
        execFile("/usr/bin/sandbox-exec", args, (_, stdout, stderr) => done({ stdout, stderr })),
      );
    });
    for (const server of servers) server.close();
    const [a, b] = [
      (first.stdout || first.stderr).trim().split(" "),
      (stdout || stderr).trim().split(" "),
    ];
    const said =
      a.length === 8 && b.length === 8
        ? [...a.slice(0, 2), ...b.slice(2)].join(" ")
        : `${a.join(" ")} / ${b.join(" ")}`.slice(0, 200);
    came[said] = [...(came[said] ?? []), port];
  }
  console.log(`=== ${name}`);
  for (const [said, ports] of Object.entries(came))
    console.log(`= ${said}: ${ports.length}: ${ports.length > 30 ? "" : ports.join(" ")}`);
}
outside.close();
