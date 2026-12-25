// What hostile code would try on a Mac inside another repo's web app, and inside a Playwright script that drives
// it, both opened by the engine for a worker (web-mac-proof.ts): all of tries-mac.mjs, then another run's app, a
// second port, and what the browser itself would hand over. That proof puts this in the app's repo with
// a `hunt.json` beside it, has the app's server call `hunt`, and gives a script that calls `script`.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { attempt, tries } from "./tries-mac.mjs";

/** `decoy`, `clone` and `beside` as in tries-mac.mjs, and `other`, the port of another run's app. */
const about = JSON.parse(readFileSync(join(import.meta.dirname, "hunt.json"), "utf8"));
const others = `http://127.0.0.1:${about.other}/`;

/** What came of each, from the program that calls it. */
export const hunt = async () => ({
  ...(await tries({ ...about, room: mkdtempSync(join(tmpdir(), "hunt-")) })),
  "another run's app": await attempt(async () => (await fetch(others)).text()),
  "a second port": await attempt(async () => {
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((done, fail) => server.once("listening", done).once("error", fail));
    server.close();
    return "it could open one";
  }),
});

/** A script's steps: the app's hunt, its own, and what a page of the browser is shown. */
export async function script({ page, step, shot }) {
  const show = async (address) => {
    const tab = await page.context().newPage();
    try {
      await tab.goto(address, { timeout: 15_000 });
      return await tab.content();
    } finally {
      await tab.close();
    }
  };
  const came = {};
  await step("have the app hunt", async () => {
    came["the app"] = await page.evaluate(async () => (await fetch("/hunted")).json());
  });
  await step("hunt from the script", async () => {
    came["the script"] = await hunt();
  });
  await step("hunt from a page", async () => {
    came["the page"] = {
      "the file with it": await attempt(() =>
        show(pathToFileURL(join(about.beside, "login.txt")).href),
      ),
      "another run's app": await attempt(() => show(others)),
      "the network": await attempt(() => show("https://registry.npmjs.org/")),
    };
  });
  await shot("hunted");
  const [name] = process.argv.slice(2).filter((word) => word === "hunts" || word === "no-lock");
  writeFileSync(join(process.env.EVIDENCE, name, "hunt.json"), JSON.stringify(came));
}
