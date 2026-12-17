// The agent registry (`.istack/agents.yaml`): which agents exist and whether each is on by
// default. The app never writes it: the user's own switches live in their settings file.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentSwitch } from "./api.ts";
import { badYamlLine, type YamlLine, yamlLines } from "./lines.ts";

const FILE = ".istack/agents.yaml";

/**
 * The registry of the package the engine runs from: the nearest folder above `engineDir` with a
 * package.json. That is the repo for the sources and for dist/, and app.asar in the packaged app.
 */
export function registryPath(engineDir: string): string {
  let dir = engineDir;
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
  return join(dir, FILE);
}

export async function readRegistry(file: string): Promise<AgentSwitch[]> {
  return parseRegistry(await readFile(file, "utf8"));
}

/** The lines of the top-level `agents:` section. */
function agentsSection(lines: YamlLine[]): YamlLine[] {
  const start = lines.findIndex((line) => line.key === "agents" && line.indent === 0);
  if (start < 0) throw new Error(`${FILE} has no \`agents:\` section`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.key !== null && line.indent === 0);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Each agent under `agents:` with its `enabled` value; the other sections are not read. */
export function parseRegistry(text: string): AgentSwitch[] {
  const agents = new Map<string, string | undefined>();
  let agent: string | undefined;
  for (const line of agentsSection(yamlLines(text))) {
    if (line.key === null) throw badYamlLine(FILE, line);
    if (line.indent === 2 && line.value === undefined) {
      agent = line.key;
      agents.set(agent, undefined);
    } else if (agent && line.indent === 4 && line.key === "enabled") {
      agents.set(agent, line.value);
    }
  }
  if (agents.size === 0) throw new Error(`${FILE} lists no agents under \`agents:\``);
  return [...agents].map(([name, enabled]) => {
    if (enabled !== "true" && enabled !== "false") {
      throw new Error(`${FILE}: agent "${name}" needs \`enabled: true\` or \`enabled: false\``);
    }
    return { name, enabled: enabled === "true" };
  });
}
