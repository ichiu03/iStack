// Temporary: which way of writing "opens its own port only" the Mac's sandbox takes. Prints one line for each.
import { spawnSync } from "node:child_process";

const P = 25_636;
const allow = (...rules) => rules.map((rule) => `(allow network-bind (${rule}))`);
const ALL = '(deny network-bind (local ip "*:*"))';
const ways = {
  "no rule": [],
  "deny *:* only": [ALL],
  "*:* then *:P": [ALL, ...allow(`local ip "*:${P}"`)],
  "*:* then localhost:P": [ALL, ...allow(`local ip "localhost:${P}"`)],
  "*:* then both": [ALL, ...allow(`local ip "*:${P}"`, `local ip "localhost:${P}"`)],
  "*:* then tcp *:P": [ALL, ...allow(`local tcp "*:${P}"`)],
  "*:* then tcp4 and tcp6": [ALL, ...allow(`local tcp4 "*:${P}"`, `local tcp6 "*:${P}"`)],
  "deny all, *:P": ["(deny network-bind)", ...allow(`local ip "*:${P}"`)],
  "deny all, localhost:P": ["(deny network-bind)", ...allow(`local ip "localhost:${P}"`)],
  "deny all, tcp *:P": ["(deny network-bind)", ...allow(`local tcp "*:${P}"`)],
  "require-not *:P": [`(deny network-bind (require-not (local ip "*:${P}")))`],
  "require-not localhost:P": [`(deny network-bind (require-not (local ip "localhost:${P}")))`],
  "*:* then *:P, and inbound": [
    ALL,
    ...allow(`local ip "*:${P}"`),
    `(allow network-inbound (local ip "*:${P}"))`,
  ],
};
const code = `
const { createServer } = require("node:net");
const tries = [["127.0.0.1", ${P}], ["::1", ${P}], ["0.0.0.0", ${P}], ["::", ${P}], ["127.0.0.1", 0], ["127.0.0.1", ${P + 1}], ["::", ${P + 1}]];
(async () => {
  const said = [];
  for (const [host, port] of tries)
    said.push(host + " " + port + "=" + await new Promise((done) => {
      const server = createServer().once("error", (error) => done(error.code));
      server.listen(port, host, () => server.close(() => done("ok")));
    }));
  console.log(said.join("  "));
})()`;
for (const [name, rules] of Object.entries(ways)) {
  const profile = ["(version 1)", "(allow default)", ...rules].join("\n");
  const args = ["-p", profile, process.execPath, "-e", code];
  const { stdout, stderr } = spawnSync("/usr/bin/sandbox-exec", args, { encoding: "utf8" });
  console.log(`${name.padEnd(28)} ${(stdout || stderr).trim()}`);
}
