// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import { buildId, enginePort, settingsPath } from "./api.ts";
import { ledgerPath } from "./ledger/ledger.ts";
import { registryPath } from "./registry.ts";
import { startEngine } from "./server.ts";

const port = enginePort(process.env);
const settingsFile = settingsPath(process.env);

try {
  const server = await startEngine({
    port,
    settingsFile,
    ledgerFile: ledgerPath(process.env),
    registryFile: registryPath(import.meta.dirname),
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
