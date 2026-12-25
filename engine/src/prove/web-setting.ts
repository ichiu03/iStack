// What a repo's package.json says of its web app, and a port for one that says nothing: for the tool that
// opens it (web.ts), and for the engine, which has to know the port before (conductor/proof-desk.ts); and what else both have to know.
import { createHash } from "node:crypto";
import { type AddressInfo, createServer } from "node:net";

/**
 * How the tool ends when the app never came up, so none of the steps was tried: a fresh agent's check that ends
 * so on the old version shows nothing, nor on the new one then (review/check-proof.ts).
 */
export const NOT_UP = 125;

/** An ask of the engine's Desk by its name and what it says, so neither side takes another for it. */
export const askId = (name: string, text: string) =>
  `${name}-${createHash("sha256").update(text).digest("hex").slice(0, 32)}`;

/** How it is said, for whoever has to. */
export const SETTING = `"istack": { "script": "<its script>", "port": <its port> } in package.json`;

/** The same for a script that makes sample data, such as an account to sign in with. */
export const SEED = `"istack": { "seed": "<its script>" } in package.json`;

/**
 * What a repo's package.json says of its app: the script that starts it, its port when that is fixed, and the
 * script that makes its sample data, when it has one.
 */
export interface WebSetting {
  script: string;
  port: number | null;
  seed: string | null;
}

/** Throws when package.json has no such script. */
function known(scripts: object, name: unknown): void {
  const script = typeof name === "string" && (scripts as Record<string, unknown>)[name];
  if (typeof script !== "string")
    throw new Error(`package.json has no script ${JSON.stringify(name)}, which its "istack" names`);
}

/** Whether a program of the user's own may listen on it. */
const isPort = (port: unknown): boolean =>
  Number.isInteger(port) && Number(port) > 1023 && Number(port) < 65536;

/** Reads that; throws what is wrong with it, or that it has no app to start. */
export function webSetting(text: string): WebSetting {
  const json = (JSON.parse(text) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const scripts = json.scripts ?? {};
  const usual = ["dev", "start"].find((name) => name in scripts);
  const { script = usual, port = null, seed = null } = json.istack ?? {};
  if (script === undefined)
    throw new Error(`package.json has no script dev or start to open the app with: say ${SETTING}`);
  known(scripts, script);
  if (seed !== null) known(scripts, seed);
  if (port !== null && !isPort(port))
    throw new Error('the port in package.json\'s "istack" is a number from 1024 to 65535');
  return { script, port, seed } as WebSetting;
}

/** A port nothing has now. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}
