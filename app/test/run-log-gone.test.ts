import { expect, it } from "vitest";
import { readRunLog } from "../src/run-log.ts";

it("a log that was deleted is said to be gone, without its path", async () => {
  const key = { repo: "octo/demo", number: 9 };
  const paths = new Map([["octo/demo#9", "/nowhere/9.log"]]);
  await expect(readRunLog(paths, key)).rejects.toThrow(/^It is no longer on this Mac\.$/);
});
