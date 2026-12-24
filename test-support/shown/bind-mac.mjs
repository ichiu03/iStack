// Temporary: which way of writing "its own port only" the Mac's sandbox takes, on many ports.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";

const random = (from, to) => from + Math.floor(Math.random() * (to - from));
const PORTS = [3000, 5173, 8080, 25_636, 49_360, 256, 4100, 32_768, 65_534]
  .filter((port) => port > 1024)
  .concat(Array.from({ length: 30 }, () => random(20_000, 32_767)))
  .concat(Array.from({ length: 20 }, () => random(49_152, 65_000)));
const both = (word) => (p) => [
  '(deny network-outbound (remote ip "*:*"))',
  `(allow network-outbound (remote ip "localhost:${p}"))`,
  '(deny network-bind (local ip "*:*"))',
  `(allow network-bind (local ip "${word}:${p}"))`,
  '(deny network-outbound (remote ip "*:4100"))',
  '(deny network-bind (local ip "*:4100"))',
];
const ways = {
  "*:P": both("*"),
  "localhost:P": both("localhost"),
  "require-not localhost:P": (p) => [
    `(deny network-outbound (require-all (remote ip "*:*") (require-not (remote ip "localhost:${p}"))))`,
    `(deny network-bind (require-not (local ip "localhost:${p}")))`,
  ],
};
const code = `
const { createServer, connect } = require("node:net");
const [port, other] = process.argv.slice(1).map(Number);
const opens = (host, port) => new Promise((done) => {
  const server = createServer().once("error", (error) => done(error.code));
  server.listen(port, host, () => server.close(() => done("ok")));
});
const reaches = (port) => new Promise((done) => {
  connect(port, "127.0.0.1").once("connect", function () { this.destroy(); done("ok"); }).once("error", (error) => done(error.code));
});
(async () => {
  const said = [];
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) said.push(await opens(host, port));
  const up = createServer().once("error", () => {});
  up.listen(port, "127.0.0.1");
  await new Promise((done) => up.once("listening", done).once("error", done));
  said.push(await reaches(port), await opens("127.0.0.1", 0), await opens("::", port + 1), await reaches(other));
  up.close();
  console.log(said.join(" "));
})()`;
const outside = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
await once(outside, "listening");
for (const [name, rules] of Object.entries(ways)) {
  const came = {};
  for (const port of PORTS) {
    const profile = ["(version 1)", "(allow default)", ...rules(port)].join("\n");
    const args = ["-p", profile, process.execPath, "-e", code, port, outside.address().port].map(
      String,
    );
    const { stdout, stderr } = spawnSync("/usr/bin/sandbox-exec", args, { encoding: "utf8" });
    const said = (stdout || stderr).trim();
    came[said] = [...(came[said] ?? []), port];
  }
  console.log(
    `=== ${name}: opens own on 4 addresses, reaches own, opens any, opens the next, reaches another's`,
  );
  for (const [said, ports] of Object.entries(came))
    console.log(`= ${said}: ${ports.length}: ${ports.join(" ")}`);
}
outside.close();
