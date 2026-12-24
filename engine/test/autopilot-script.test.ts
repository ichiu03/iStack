// What the /alfred skill runs when the user names autopilot or says they're going to bed (autopilot.sh),
// against a real engine: it says what would happen first, and turns it on only by the user's own words.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type ApprovalsWorld, approvalsWorld } from "../../test-support/autopilot-world.ts";
import { runSkillScript } from "../../test-support/skill-script.ts";

let w: ApprovalsWorld;
beforeEach(async () => {
  w = await approvalsWorld();
});
afterEach(() => w.close());

const script = (...args: string[]) => runSkillScript("autopilot.sh", args, w.port);

it("says what it would do, and does it once the user said so in their own words", async () => {
  expect(await script()).toEqual({
    code: 0,
    said: "Autopilot is off.\nNo ticket is approved, so there is nothing for it to cover.",
  });
  await w.approve(7);
  const { said } = await script();
  const { offer } = await w.view();
  expect(said).toContain(`Say this back, and wait for their yes: ${offer?.says}`);
  expect(said).toContain("closing its lid still puts it to sleep");
  const version = /^Version: (\w+)$/m.exec(said)?.[1] ?? "";

  expect(await script("--on", version, "sounds good")).toMatchObject({
    ...{ code: 1, said: expect.stringMatching(/^Not done: autopilot turns on only when/) },
  });
  expect(await script("--on", "0000", "I'm going to bed")).toMatchObject({
    ...{ code: 1, said: expect.stringMatching(/look again first/) },
  });
  expect((await w.view()).on).toBeNull();

  // As a phone or a transcript writes it.
  expect((await script("--on", version, "don’t turn autopilot on")).code).toBe(1);
  expect((await w.view()).on).toBeNull();

  const words = "Yes, I’m going to bed. Good night!";
  const on = await script("--on", version, words);
  expect(on).toMatchObject({ code: 0, said: expect.stringMatching(/^Autopilot is on\. .*#7/) });
  expect(on.said).toContain("Your Mac stays awake until the work ends");
  expect((await w.view()).on).toMatchObject({ bed: true, words });

  expect((await script()).said).not.toContain("Version:"); // nothing is left to say yes to
  expect((await script("--off")).said).toBe("Autopilot is off."); // and never offers it again
  expect((await w.view()).on).toBeNull();
});

it("takes them to bed, or covers more, when it is on already by the switch", async () => {
  await w.approve(7);
  await w.turnOn({ bed: false });
  const offered = async () => {
    const { said } = await script();
    expect(said).toMatch(/^Autopilot is on\. .*#7/);
    const { offer } = await w.view();
    expect(said).toContain(`Say this back, and wait for their yes: ${offer?.says}`);
    return { said, version: /^Version: (\w+)$/m.exec(said)?.[1] ?? "" };
  };
  const { said, version } = await offered();
  expect(said).toContain("closing its lid still puts it to sleep");
  const on = await script("--on", version, "I'm going to bed");
  expect(on.said).toContain("Your Mac stays awake until the work ends");
  expect((await w.view()).on).toMatchObject({ bed: true });

  await w.approve(8);
  const more = await offered();
  expect(more.said).not.toContain("closing its lid still puts it to sleep. "); // they are in bed
  await script("--on", more.version, "turn on autopilot");
  const { on: now } = await w.view();
  expect([now?.bed, now?.tickets.map((one) => one.number)]).toEqual([true, [7, 8]]);
});

it("says what still goes on once it is off", async () => {
  await w.start(7);
  await w.turnOn({ bed: false });
  expect((await script("--off")).said).toBe(
    "Autopilot is off.\n#7 is still being built, and that goes on until you press Stop there.",
  );
  expect((await script("--off")).said).toBe("Autopilot is off.");
});

it("says how it is used on a Mac too, whose sed knows no more than POSIX", async () => {
  const bin = w.file("posix-bin");
  await mkdir(bin);
  // GNU's sed, held to what a Mac's own knows.
  const sed = [
    "#!/bin/sh",
    `PATH='${process.env.PATH}'`,
    'case "$(sed --version 2>&1)" in *GNU*) exec sed --posix "$@" ;; esac',
    'exec sed "$@"',
  ];
  await writeFile(join(bin, "sed"), sed.join("\n"), { mode: 0o755 });
  const path = `${bin}:${process.env.PATH}`;
  const { code, said } = await runSkillScript("autopilot.sh", ["on"], w.port, { PATH: path });
  expect([code, said]).toEqual([
    2,
    expect.stringMatching(/^autopilot\.sh .*\n.*\n?.*--on <version>/),
  ]);
});

it("refuses arguments it doesn't know, and says how it is used", async () => {
  await w.approve(7);
  for (const args of [["--on"], ["--on", "x"], ["on"], ["--off", "x"]]) {
    const { code, said } = await script(...args);
    expect([code, said.split("\n")[0]]).toEqual([2, expect.stringMatching(/^autopilot\.sh /)]);
  }
  expect((await w.view()).on).toBeNull();
});
