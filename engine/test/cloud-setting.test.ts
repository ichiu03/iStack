// The one switch for running tickets in the cloud, over HTTP: off until the user turns it on.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { ROUTES } from "../src/api.ts";

let w: StartsWorld;
const limit = { minutes: 180, usd: 37.5 };
afterEach(() => w.close());

it("is off until a valid line says otherwise, and says where a run there ends", async () => {
  w = await startsWorld();
  const read = () => w.get(ROUTES.cloud);
  expect(await read()).toEqual({ cloud: "off", limit });
  await writeFile(w.file("settings"), "cloud=yes\n");
  expect(await read()).toEqual({ cloud: "off", limit });
  await writeFile(w.file("settings"), "cloud=on\n");
  expect(await read()).toEqual({ cloud: "on", limit });
});

it("is saved, with the file's other lines kept, and takes nothing but on and off", async () => {
  w = await startsWorld();
  await writeFile(w.file("settings"), "look=kitchen\nmic=on\n");
  const put = (cloud: string) => w.send("PUT", ROUTES.cloud, { cloud });
  expect((await put("on")).body).toEqual({ cloud: "on", limit });
  expect((await put("sometimes")).status).toBe(400);
  const lines = (await readFile(w.file("settings"), "utf8")).trim().split("\n");
  expect(lines.sort()).toEqual(["cloud=on", "look=kitchen", "mic=on"]);
});
