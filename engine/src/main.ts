// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import { dirname } from "node:path";
import { buildId, enginePort, settingsPath } from "./api.ts";
import { storePath } from "./conductor/store.ts";
import { runGh } from "./gh.ts";
import { ledgerPath } from "./ledger/ledger.ts";
import { registryPath } from "./registry.ts";
import { startEngine } from "./server.ts";

const port = enginePort(process.env);
const settingsFile = settingsPath(process.env);
const registryFile = registryPath(import.meta.dirname);

try {
  const server = await startEngine({
    port,
    settingsFile,
    ledgerFile: ledgerPath(process.env),
    registryFile,
    ticketsFile: storePath(process.env),
    // gh runs in the project folder, so it picks the project's GitHub repo.
    gh: runGh(dirname(dirname(registryFile))),
    build: await buildId(import.meta.dirname),
  });
  console.log(`istack engine listening on http://127.0.0.1:${port} (settings: ${settingsFile})`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.close(() => process.exit(0)));
  }
} catch (error) {
  console.error(`istack engine could not start on port ${port}: ${(error as Error).message}`);
  process.exit(1);
}
