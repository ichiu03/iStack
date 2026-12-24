// The one switch for running tickets in the cloud, over HTTP: off until the user turns it on.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { ROUTES } from "../src/api.ts";

let w: StartsWorld;
afterEach(() => w.close());

it("is off, five at once, until a valid line says otherwise", async () => {
  w = await startsWorld();
  const read = () => w.get(ROUTES.cloud);
  expect(await read()).toEqual({ cloud: "off", at_once: 5 });
  await writeFile(w.file("settings"), "cloud=yes\ncloud_at_once=0\n");
  expect(await read()).toEqual({ cloud: "off", at_once: 5 });
  await writeFile(w.file("settings"), "cloud=on\ncloud_at_once=12\n");
  expect(await read()).toEqual({ cloud: "on", at_once: 12 });
});

it("is saved, with the file's other lines kept, and takes nothing but on and off", async () => {
  w = await startsWorld();
  await writeFile(w.file("settings"), "look=kitchen\ncloud_at_once=3\n");
  const put = (cloud: string) => w.send("PUT", ROUTES.cloud, { cloud });
  expect((await put("on")).body).toEqual({ cloud: "on", at_once: 3 });
  expect((await put("sometimes")).status).toBe(400);
  const lines = (await readFile(w.file("settings"), "utf8")).trim().split("\n");
  expect(lines.sort()).toEqual(["cloud=on", "cloud_at_once=3", "look=kitchen"]);
});
