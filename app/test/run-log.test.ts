import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Board } from "../../engine/src/api.ts";
import { LOG_BYTES, logPaths, readRunLog } from "../src/run-log.ts";

const KEY = { repo: "owner/repo", number: 7 };

/** The logs of a board whose one run logs to `log`. */
const boardWith = (log: string) =>
  logPaths({
    tickets: [
      { ...KEY, run: { attempt: { log } } },
      { ...KEY, number: 8, run: null },
    ],
  } as unknown as Board);

async function logFile(text: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), "istack-log-")), "run.log");
  await writeFile(file, text);
  return file;
}

describe("a run's full log", () => {
  it("is read whole from the path the board gave", async () => {
    expect(await readRunLog(boardWith(await logFile("one\ntwo\n")), KEY)).toBe("one\ntwo\n");
  });

  it("is only its end, from a whole line, when it is long", async () => {
    const line = `${"x".repeat(99)}\n`;
    const text = await readRunLog(boardWith(await logFile(line.repeat(8_000))), KEY);
    expect(text.length).toBeLessThanOrEqual(LOG_BYTES + 100);
    const [first, second] = text.split("\n");
    expect(first).toBe("(only the end is shown)");
    expect(`${second}\n`).toBe(line);
  });

  it("still opens once the run ended, and is the new one after another starts", async () => {
    const before = boardWith(await logFile("why it stopped\n"));
    const ended = logPaths({ tickets: [{ ...KEY, run: null }] } as unknown as Board, before);
    expect(await readRunLog(ended, KEY)).toBe("why it stopped\n");
    const log = await logFile("again\n");
    const again = { tickets: [{ ...KEY, run: { attempt: { log } } }] } as unknown as Board;
    expect(await readRunLog(logPaths(again, ended), KEY)).toBe("again\n");
  });

  it("is refused for a ticket the board gave no log, and for a link to another file", async () => {
    const real = await logFile("secret\n");
    const paths = boardWith(real);
    await expect(readRunLog(paths, { ...KEY, number: 8 })).rejects.toThrow("no log to show");
    await expect(readRunLog(paths, { ...KEY, repo: real })).rejects.toThrow("no log to show");
    const link = `${real}.link`;
    await symlink(real, link);
    await expect(readRunLog(boardWith(link), KEY)).rejects.toThrow();
  });
});
