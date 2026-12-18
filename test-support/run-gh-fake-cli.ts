// The fake GitHub for runs as a command (see fakeRunGhBin):
// run-gh-fake-cli.ts <world.json> <prs.json> <owner/name> <gh args>.
import { answerGh } from "./worker-fake.ts";

const [worldFile = "", prsFile = "", repo = "", ...args] = process.argv.slice(2);
try {
  process.stdout.write(await answerGh(worldFile, prsFile, repo, args));
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
