// The fake gh as a command (see fakeGhBin): github-fake-cli.ts <world.json> <owner/name> <gh args>.
import { readFileSync } from "node:fs";
import { type FakeIssue, fakeGh, world } from "./github-fake.ts";

const [worldFile = "", repo = "", ...args] = process.argv.slice(2);
const issues = JSON.parse(readFileSync(worldFile, "utf8")) as FakeIssue[];
try {
  process.stdout.write(await fakeGh(() => world(...issues), [], repo)(args));
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
