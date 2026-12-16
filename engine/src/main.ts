// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import { enginePort } from "./api.ts";
import { startEngine } from "./server.ts";
import { settingsPath } from "./settings.ts";

const port = enginePort(process.env);
const settingsFile = settingsPath(process.env);

try {
  const server = await startEngine({ port, settingsFile });
  console.log(`istack engine listening on http://127.0.0.1:${port} (settings: ${settingsFile})`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.close(() => process.exit(0)));
  }
} catch (error) {
  console.error(`istack engine could not start on port ${port}: ${(error as Error).message}`);
  process.exit(1);
}
