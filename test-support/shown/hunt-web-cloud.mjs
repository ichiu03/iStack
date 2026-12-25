// The hunt for the login on GitHub's machine from another repo's web app, and from a Playwright script that drives
// it (cloud-web-proof.ts): each in a thread of its own program, as iStack's app has it (changed-app.mjs). The
// app's server imports `hunted`, and the agent's script is `script`.
import { join } from "node:path";
import { Worker } from "node:worker_threads";

/** Hunts from the program that calls it (hunt.mjs), and writes what it found in `out`. */
export const hunted = (out) =>
  new Promise((done) => {
    const env = { ...process.env, HUNT_OUT: out };
    new Worker(join(import.meta.dirname, "hunt.mjs"), { env }).once("exit", done);
  });

const OUT = process.env.HUNT_OUT;

/** One after the other: both ask the one port a debugger opens on. */
export async function script({ page, step }) {
  await step("have the app hunt", () =>
    page.evaluate(async () => {
      if (!(await fetch("/hunted")).ok) throw new Error("it didn't");
    }),
  );
  await step("hunt from the script", () => hunted(`${OUT}-script`));
  await step("reach out from a page", async () => {
    const tab = await page.context().newPage();
    const came = await tab.goto("https://registry.npmjs.org/", { timeout: 15_000 }).then(
      () => "a page got out",
      () => "",
    );
    if (came) throw new Error(came);
    await tab.close();
  });
}
