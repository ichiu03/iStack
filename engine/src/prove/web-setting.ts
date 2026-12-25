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

/** What a repo's package.json says of its app: the script that starts it, and its port when that is fixed. */
export interface WebSetting {
  script: string;
  port: number | null;
}

/** Reads that; throws what is wrong with it, or that it has no app to start. */
export function webSetting(text: string): WebSetting {
  const json = (JSON.parse(text) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const scripts = json.scripts ?? {};
  const { script = ["dev", "start"].find((name) => name in scripts), port = null } =
    json.istack ?? {};
  if (script === undefined)
    throw new Error(`package.json has no script dev or start to open the app with: say ${SETTING}`);
  if (typeof script !== "string" || typeof scripts[script] !== "string")
    throw new Error(
      `package.json has no script ${JSON.stringify(script)}, which its "istack" names`,
    );
  const fine =
    port === null || (Number.isInteger(port) && Number(port) > 1023 && Number(port) < 65536);
  if (!fine) throw new Error('the port in package.json\'s "istack" is a number from 1024 to 65535');
  return { script, port: port as number | null };
}

/** A port nothing has now. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}
