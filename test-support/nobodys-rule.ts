// A rule for the tests that need a ticket no agent can take: research goes to two agents that are off.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The labels of such a ticket. */
export const NOBODYS = ["status:triage", "type:research", "risk:medium"];

const RULE = `routing:
  - name: nobodys
    match: {type: research}
    agent: codex
    model: default
    fallback: {agent: devin, model: default}
`;

export const withNobodysRule = (registry: string) => registry.replace(/^routing:\n/m, RULE);

/** A copy of `registry` with that rule, in `dir`. */
export async function nobodysRegistry(registry: string, dir: string): Promise<string> {
  const file = join(dir, "agents.yaml");
  await writeFile(file, withNobodysRule(await readFile(registry, "utf8")));
  return file;
}
