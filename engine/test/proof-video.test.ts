// The video of a proof (.claude/skills/verify-istack/video.ts): steps held long enough to read, the file
// it makes, and what Electron is told where there is no display or another sandbox. That a player
// plays it is e2e/prove.spec.ts.
import { describe, expect, it } from "vitest";
import {
  electronFlags,
  type Frame,
  readable,
  webm,
} from "../../.claude/skills/verify-istack/video.ts";

const frame = (at: number, words: string, spot: Frame["spot"] = null): Frame => ({
  ...{ at, words, spot, jpeg: "" },
});
const times = (frames: Frame[]) => readable(frames).map(({ at }) => at);

describe("a video's steps", () => {
  it("each stay long enough to read, and what follows moves along", () => {
    expect(
      times([frame(0, "one"), frame(10, "two"), frame(20, "two"), frame(30, "three")]),
    ).toEqual([0, 700, 710, 1400]);
  });

  it("stay as filmed when they were slow enough", () => {
    expect(times([frame(0, "one"), frame(900, "two"), frame(2000, "three")])).toEqual([
      0, 900, 2000,
    ]);
  });

  it("show where the mouse was pressed as long", () => {
    const press = { x: 0.5, y: 0.5 };
    expect(times([frame(0, "click", press), frame(5, "click"), frame(9, "see")])).toEqual([
      0, 700, 1400,
    ]);
  });
});

describe("a video's file", () => {
  /** The bytes that say how far a picture is from its cluster's start, and whether it stands alone. */
  const block = (ms: number, key: boolean) => {
    const bytes = Buffer.from([0x81, 0, 0, key ? 0x80 : 0]);
    bytes.writeInt16BE(ms, 1);
    return bytes;
  };
  const chunk = (at: number, key: boolean, text: string) => ({
    ...{ at, key, data: Buffer.from(text).toString("base64") },
  });

  it("is a WebM that starts again at each picture that stands alone", () => {
    const chunks = [chunk(0, true, "AAAA"), chunk(40, false, "BBBB"), chunk(40_000, true, "CCCC")];
    const file = webm(chunks, { width: 1100, height: 720 }, 41_000);
    expect(file.toString("hex", 0, 4)).toBe("1a45dfa3");
    expect(file.includes("V_VP8")).toBe(true);
    const clusters = file.toString("latin1").split("\u001f\u0043\u00b6\u0075").length - 1;
    expect(clusters).toBe(2);
    // Counted from its cluster's start: a picture's own time has only two bytes.
    for (const [ms, key, text] of [
      [0, true, "AAAA"],
      [40, false, "BBBB"],
      [0, true, "CCCC"],
    ] as const)
      expect(file.includes(Buffer.concat([block(ms, key), Buffer.from(text)]))).toBe(true);
  });
});

describe("what Electron is told", () => {
  it.each<[string, NodeJS.ProcessEnv, NodeJS.Platform, string[]]>([
    ["nothing on a Mac", {}, "darwin", []],
    ["nothing on Linux with a display", { DISPLAY: ":1" }, "linux", []],
    ["to draw on none where there is none", {}, "linux", ["--ozone-platform=headless"]],
    [
      "to leave its own sandbox out in Claude Code's",
      { SANDBOX_RUNTIME: "1", DISPLAY: ":1" },
      "linux",
      ["--no-sandbox"],
    ],
  ])("is %s", (_, env, platform, flags) => {
    expect(electronFlags(env, platform)).toEqual(flags);
  });
});
