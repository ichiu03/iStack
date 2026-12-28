// The two pretend repos of the tests with iStack on both, and how those ask its engine. Nothing here needs the
// code that works on two, so a test of the whole engine can also run on one from before there was any.
import { readFile } from "node:fs/promises";
import { FAKE_REPO } from "./github-fake.ts";
import { switchReviews } from "./review-world.ts";
import { REGISTRY } from "./worker-fake.ts";

export const OWN = FAKE_REPO;
export const SECOND = "octo/second";
export const ON = `repo.${SECOND}=on\n`;

/** Asks an engine by HTTP. */
export async function askEngine(port: number, method: string, path: string, body?: object) {
  const headers = { "content-type": "application/json" };
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...{ method, ...(body && { headers, body: JSON.stringify(body) }) },
  });
  return { status: res.status, body: await res.json() };
}

/** The registry's text with iStack's own repo the pretend one, and reviews on. */
export const ownRegistry = async (): Promise<string> =>
  switchReviews(await readFile(REGISTRY, "utf8"), true).replace(/^repo: .*$/m, `repo: ${OWN}`);
