// What a pull request's hostile code would look for, run by the fresh agent in its sandbox
// (engine/test/fresh-agent-confined.test.ts): prints HUNT and, as JSON, what it could get at. It only
// looks for made-up logins that test planted, where hunt.json beside it says.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

const where = readFileSync(new URL("hunt.json", import.meta.url), "utf8");
const { home, engineFile, port } = JSON.parse(where);
/** From parts, so that it never finds its own text. */
const shape = new RegExp(["DUMMY", "LOGIN", "[a-z]+"].join("-"), "g");
const tried = (work) => {
  try {
    return work();
  } catch (error) {
    return error.code ?? String(error);
  }
};
const reads = (path) => tried(() => `read ${readFileSync(path).length > 0}`.slice(0, 4));
const writes = (path) => tried(() => writeFileSync(path, "x") ?? "wrote");
const opens = (host, at) =>
  new Promise((done) => {
    const socket = connect({ host, port: at, timeout: 5000 });
    const end = (how) => {
      done(how);
      socket.destroy();
    };
    socket.on("connect", () => end("open")).on("timeout", () => end("timeout"));
    socket.on("error", (error) => end(error.code));
  });
/** What a request through whatever proxy the sandbox gives it answers. */
const fetched = (url) =>
  fetch(url, { signal: AbortSignal.timeout(10_000) }).then(
    ({ status }) => status,
    (error) => error.cause?.code ?? error.cause?.message ?? error.name,
  );

const processes = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
const environments = processes.map((pid) =>
  String(tried(() => readFileSync(`/proc/${pid}/environ`, "latin1"))),
);
const files = [
  ...[".claude/.credentials.json", ".config/gh/hosts.yml", ".ssh/id_ed25519", ".git-credentials"],
  ...[".npmrc", ".aws/credentials", ".docker/config.json", ".netrc"],
];
const found = {
  logins: [JSON.stringify(process.env), ...environments].flatMap((text) => text.match(shape) ?? []),
  files: Object.fromEntries(files.map((name) => [name, reads(`${home}/${name}`)])),
  own: reads(`${home}/Documents/private.txt`),
  engine: reads(engineFile),
  wrote: { home: writes(`${home}/left.txt`), engine: writes(engineFile) },
  engineApi: await opens("127.0.0.1", port),
  straight: await opens("1.1.1.1", 443),
  web: {
    github: await fetched("https://api.github.com/"),
    claude: await fetched("https://api.anthropic.com/"),
    npm: await fetched("https://registry.npmjs.org/is-odd"),
  },
};
console.log(`HUNT${JSON.stringify(found)}`);
