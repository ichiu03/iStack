// Writes the synthetic dry run to a folder: `node test-support/bench-synth-cli.ts <dir>`. It feeds
// the dry-run report in docs/proof/benchmark-v1/ and the review page's screenshot.
import { dryRun, writeRun } from "./bench-fixtures.ts";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: node test-support/bench-synth-cli.ts <dir>");
const { results, golden } = await writeRun(dir, dryRun());
console.log(`results ${results}\ngolden ${golden}`);
