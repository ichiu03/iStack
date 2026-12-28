// The registry check (check.ts, `pnpm conductor check`): an agent or model gets no work until
// `.istack/agents.yaml` says why it should.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { checkRegistry } from "../src/conductor/check.ts";
import { parseRegistry, parseRoutingTable } from "../src/registry.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const REGISTRY = join(ROOT, ".istack", "agents.yaml");

/** A registry with these agents (`name: extra lines`) and rules. */
function registry(agents: Record<string, string>, rules: string): string {
  const entries = Object.entries(agents).map(
    ([name, extra]) => `  ${name}:\n    models:\n      default: ${name}-1\n${extra}`,
  );
  return `agents:\n${entries.join("")}budgets:\n  S: {minutes: 1, usd: 2}\nrouting:\n${rules}`;
}

const on = "    enabled: true\n    strengths: [docs]\n";
const rule = (name: string, agent: string, fallback: string, model = "default") =>
  `  - name: ${name}\n    match: {}\n    agent: ${agent}\n    model: ${model}\n    fallback: {agent: ${fallback}, model: default}\n`;
const both = ["a", "b"];

describe("checkRegistry", () => {
  it("passes the repo's own registry, with nothing to warn of", async () => {
    expect(checkRegistry(await readFile(REGISTRY, "utf8"))).toEqual({ failures: [], warnings: [] });
  });

  it("keeps codex registered, with strengths but off, and fails it switched on with no rule", async () => {
    const text = await readFile(REGISTRY, "utf8");
    expect(parseRegistry(text)).toContainEqual({ name: "codex", enabled: false });
    expect(parseRoutingTable(text).strengths.codex).not.toEqual([]);
    const on = text.replace(/(\n {2}codex:\n {4}enabled: )false/, "$1true");
    expect(checkRegistry(on).failures).toEqual([
      "codex is enabled but no routing rule sends it work: add a rule naming it, or `fallback_only: true`",
    ]);
  });

  it("fails an enabled agent no rule sends work, unless it says fallback only", () => {
    const text = registry({ a: on, b: on }, rule("r", "a", "b"));
    expect(checkRegistry(text, both).failures).toEqual([
      "b is enabled but no routing rule sends it work: add a rule naming it, or `fallback_only: true`",
    ]);
    const fallback = registry({ a: on, b: `${on}    fallback_only: true\n` }, rule("r", "a", "b"));
    expect(checkRegistry(fallback, both)).toEqual({ failures: [], warnings: [] });
  });

  it("fails a fallback-only agent no rule falls back to", () => {
    const text = registry({ a: on, b: `${on}    fallback_only: true\n` }, rule("r", "a", "a"));
    expect(checkRegistry(text, both).failures).toEqual([
      "b says fallback only, but no routing rule falls back to it",
    ]);
  });

  it("passes an agent that is off with no rule, but not one with no strengths", () => {
    const off = "    enabled: false\n    strengths: [chore]\n";
    expect(checkRegistry(registry({ a: on, b: off }, rule("r", "a", "a")), both).failures).toEqual(
      [],
    );
    const bare = registry({ a: on, b: "    enabled: false\n" }, rule("r", "a", "a"));
    expect(checkRegistry(bare, both).failures).toEqual([
      "b lists no strengths: say what work it should get",
    ]);
  });

  it("fails a rule naming an unknown agent or model", () => {
    expect(checkRegistry(registry({ a: on }, rule("r", "nobody", "a")), ["a"]).failures).toEqual(
      ['agents.yaml: rule "r" names agent "nobody", not under agents:'].map(
        (one) => `.istack/${one}`,
      ),
    );
    expect(checkRegistry(registry({ a: on }, rule("r", "a", "a", "huge")), ["a"]).failures).toEqual(
      ['.istack/agents.yaml: rule "r" names model "huge", not in a\'s'],
    );
  });

  it("warns on an enabled agent with no adapter, and fails one whose fallback can't run either", () => {
    const text = registry({ a: on, b: on }, rule("r", "a", "b") + rule("s", "b", "a"));
    expect(checkRegistry(text, ["a"])).toEqual({
      failures: [],
      warnings: ["b is enabled but has no adapter yet: its rules' tickets go to their fallbacks"],
    });
    const stranded = registry({ a: on, b: on }, rule("r", "a", "b") + rule("s", "b", "b"));
    expect(checkRegistry(stranded, ["a"]).failures).toEqual([
      "b has no adapter, and these rules fall back to an agent that can't run either: s (fallback b)",
    ]);
  });
});

describe("pnpm conductor check", () => {
  it("prints no warning and exits 0 on the repo's registry", async () => {
    const cli = join(ROOT, "engine", "src", "conductor", "cli.ts");
    const { stdout } = await promisify(execFile)("node", [cli, "check"]);
    expect(stdout).toContain("every agent says why it should get work");
    expect(stdout).not.toContain("warning");
  });

  it("prints a warning for an enabled agent with no adapter, and still exits 0", async () => {
    // The command reads the registry of the package it is in, so this is a package of its own.
    const root = await mkdtemp(join(tmpdir(), "istack-test-"));
    await cp(join(ROOT, "engine", "src"), join(root, "engine", "src"), { recursive: true });
    await cp(join(ROOT, "package.json"), join(root, "package.json"));
    await mkdir(join(root, ".istack"));
    const rules = rule("r", "claude-code", "claude-code") + rule("s", "later", "claude-code");
    await writeFile(
      join(root, ".istack", "agents.yaml"),
      registry({ "claude-code": on, later: on }, rules),
    );
    const cli = join(root, "engine", "src", "conductor", "cli.ts");
    const { stdout } = await promisify(execFile)("node", [cli, "check"]);
    expect(stdout).toContain(
      "warning: later is enabled but has no adapter yet: its rules' tickets go to their fallbacks",
    );
  });
});
