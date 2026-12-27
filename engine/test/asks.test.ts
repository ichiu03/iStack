// The look at what a run asks while it goes on (engine/src/conductor/asks.ts), whatever its agent did to the folder
// it asks in: that is the engine's own look, so nothing there may end the engine or keep it busy.
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { Asks } from "../src/conductor/asks.ts";

/** A look at the folder `name` of an outbox, which holds `files`; what it was asked, and its answers' names. */
async function world(files: string[], name = "asks") {
  const dir = await mkdtemp(join(tmpdir(), "istack-asks-"));
  const [box, answers] = [join(dir, "box"), join(dir, "answers")];
  for (const one of [box, answers, join(box, "asks")]) await mkdir(one);
  for (const file of files) await writeFile(join(box, "asks", file), "{}");
  const answer = vi.fn(async () => ({}));
  const places = { box, asks: join(box, name), answers, lookMs: 5, say: () => {} };
  const asks = new Asks({ ...places, answer });
  asks.start();
  return {
    asks,
    answer,
    leave: (file: string) => writeFile(join(box, "asks", file), "{}"),
    answers,
  };
}
const named = (count: number) => Array.from({ length: count }, (_, i) => `a${i}.json`);

it("goes on when the folder can't be looked at, as when its agent has shut its outbox", async () => {
  // A name no disk takes fails as that does, and for root too, whom no mode keeps out.
  const { asks, answer } = await world([], "x".repeat(300));
  await sleep(50);
  await expect(asks.close()).resolves.toBeUndefined();
  expect(answer).not.toHaveBeenCalled();
});

it("answers no more than a folder of asks can hold, however many there are", async () => {
  const { asks, answer, answers, leave } = await world(named(250));
  await expect.poll(async () => (await readdir(answers)).length, { timeout: 20_000 }).toBe(200);
  await leave("later.json");
  await sleep(50);
  await asks.close();
  expect(answer).toHaveBeenCalledTimes(200);
});

it("reads a folder with more in it than asks only once", async () => {
  const others = Array.from({ length: 201 }, (_, i) => `z${i}`);
  const { asks, answer, leave } = await world([...named(1), ...others]);
  await expect.poll(() => answer.mock.calls).toHaveLength(1);
  await leave("later.json");
  await sleep(50);
  await asks.close();
  expect(answer).toHaveBeenCalledTimes(1);
});
