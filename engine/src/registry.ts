// The agent registry (`.istack/agents.yaml`): which agents exist and whether each is on by
// default, the GitHub repo they work on, and the conductor's routing table. The app never writes
// it: the user's own switches live in their settings file.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type AgentSwitch, type CostKind, EFFORTS, type Effort, type RoleTerms } from "./api.ts";
import { badYamlLine, uncomment, type YamlLine, yamlLines } from "./lines.ts";

const FILE = ".istack/agents.yaml";

/**
 * The package the engine runs from: the nearest folder above `engineDir` with a package.json. That
 * is the repo for the sources and for dist/, and app.asar in the packaged app.
 */
export function packageRoot(engineDir: string): string {
  let dir = engineDir;
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

/** The registry of the package the engine runs from. */
export const registryPath = (engineDir: string): string => join(packageRoot(engineDir), FILE);

export async function readRegistry(file: string): Promise<AgentSwitch[]> {
  return parseRegistry(await readFile(file, "utf8"));
}

/** The lines of a top-level section, such as `agents:`. */
function section(lines: YamlLine[], name: string): YamlLine[] {
  const start = lines.findIndex((line) => line.key === name && line.indent === 0);
  if (start < 0) throw new Error(`${FILE} has no \`${name}:\` section`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.key !== null && line.indent === 0);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Each agent under `agents:` with its `enabled` value; the other sections are not read. */
export function parseRegistry(text: string): AgentSwitch[] {
  const agents = new Map<string, string | undefined>();
  let agent: string | undefined;
  for (const line of section(yamlLines(text), "agents")) {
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

/** The GitHub repo the conductor works on, `owner/name`: every gh call names it with `-R`. */
export function parseRepo(text: string): string {
  const line = yamlLines(text).find((one) => one.key === "repo" && one.indent === 0);
  const repo = line?.key ? line.value : undefined;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error(`${FILE} needs a \`repo: owner/name\` line, the GitHub repo to work on`);
  }
  return repo;
}

export async function readRepo(file: string): Promise<string> {
  return parseRepo(await readFile(file, "utf8"));
}

/**
 * Whether a repo is iStack's own, which the engine's registry names: its rules are the files the engine was
 * built with. Any other goes by its own. ISTACK_OWN_REPO, for tests, names another in its place.
 */
export async function isOwnRepo(repo: string): Promise<boolean> {
  const { ISTACK_OWN_REPO: own, ISTACK_REGISTRY: registry } = process.env;
  const name = own || (await readRepo(registry || registryPath(import.meta.dirname)));
  return repo.toLowerCase() === name.toLowerCase();
}

export const MATCH_KEYS = ["type", "risk", "size", "complexity"] as const;
type MatchKey = (typeof MATCH_KEYS)[number];

export interface Budget {
  minutes: number;
  usd: number;
}

export interface Rule {
  name: string;
  /** The labels a ticket needs, each one of the listed values; `{}` matches any ticket. */
  match: Partial<Record<MatchKey, string[]>>;
  /** The agent's name and its model's key under `models:`, as are the fallback's. */
  agent: string;
  model: string;
  fallback: { agent: string; model: string };
}

export interface RoutingTable {
  /** Each agent's models: key to model id. */
  models: Record<string, Record<string, string>>;
  /** How hard each agent thinks, whatever the ticket: its `effort:`. */
  efforts: Record<string, Effort>;
  /** Each agent's `strengths:`, the kinds of work it is good at; [] when it lists none. */
  strengths: Record<string, string[]>;
  /** The agents whose entry says `fallback_only: true`: no rule need send them work. */
  fallbackOnly: string[];
  /** Budget by size; a size with none is too big to route. */
  budgets: Record<string, Budget>;
  /** In order: the first match wins. */
  rules: Rule[];
}

/** A one-line flow map, `{key: value, key: [a, b]}`; a list value becomes an array. */
function flowMap(text: string, where: string): Record<string, string | string[]> {
  const inner = /^\{(.*)\}$/.exec(text)?.[1];
  if (inner === undefined) throw new Error(`${FILE}: ${where} needs a {key: value} map`);
  const map: Record<string, string | string[]> = {};
  for (const pair of inner.split(/,(?![^[]*\])/).filter((one) => one.trim())) {
    const [, key, value = ""] = /^\s*([\w.-]+):\s*(.*?)\s*$/.exec(pair) ?? [];
    if (!key) throw new Error(`${FILE}: ${where} can't read "${pair.trim()}"`);
    const list = /^\[(.*)\]$/.exec(value)?.[1];
    map[key] = list === undefined ? value : list.split(",").map((one) => one.trim());
  }
  return map;
}

function parseModels(lines: YamlLine[]): RoutingTable["models"] {
  const models: RoutingTable["models"] = {};
  let agent: Record<string, string> | undefined;
  let inModels = false;
  for (const line of lines) {
    if (line.key === null) continue;
    if (line.indent === 2) models[line.key] = agent = {};
    if (line.indent === 4) inModels = line.key === "models";
    if (line.indent === 6 && inModels && agent && line.value) agent[line.key] = line.value;
  }
  return models;
}

/** A one-line flow list, `[a, b]`, as its items; anything else as no items. */
const flowList = (text: string | undefined) =>
  (/^\[(.*)\]$/.exec(text ?? "")?.[1] ?? "")
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);

/** Each agent's own `key: value` lines (indent 4), by agent. */
function agentFields(lines: YamlLine[]): Map<string, Map<string, string | undefined>> {
  const agents = new Map<string, Map<string, string | undefined>>();
  let fields: Map<string, string | undefined> | undefined;
  for (const line of lines) {
    if (line.key === null) continue;
    if (line.indent === 2) {
      fields = new Map();
      agents.set(line.key, fields);
    } else if (line.indent === 4) fields?.set(line.key, line.value);
  }
  return agents;
}

/** How hard an agent thinks whose entry doesn't say. */
const UNSAID: Effort = "medium";

function effortOf(agent: string, said = UNSAID as string): Effort {
  const effort = EFFORTS.find((one) => one === said);
  if (effort) return effort;
  throw new Error(`${FILE}: agent "${agent}" needs \`effort:\` ${EFFORTS.join(", ")}, not ${said}`);
}

/** Each agent's `effort:` and `strengths:`, and whether it says `fallback_only: true`. */
function parseProfiles(
  lines: YamlLine[],
): Pick<RoutingTable, "efforts" | "strengths" | "fallbackOnly"> {
  const agents = [...agentFields(lines)];
  return {
    efforts: Object.fromEntries(
      agents.map(([agent, fields]) => [agent, effortOf(agent, fields.get("effort"))]),
    ),
    strengths: Object.fromEntries(
      agents.map(([agent, fields]) => [agent, flowList(fields.get("strengths"))]),
    ),
    fallbackOnly: agents
      .filter(([, fields]) => fields.get("fallback_only") === "true")
      .map(([agent]) => agent),
  };
}

/** The default model and the effort of `agent`, from its entry alone: the other sections aren't read. */
export async function readAgentTerms(file: string, agent: string): Promise<RoleTerms> {
  const agents = section(yamlLines(await readFile(file, "utf8")), "agents");
  const model = parseModels(agents)[agent]?.default;
  if (!model) throw new Error(`${FILE}: agent "${agent}" needs a \`default\` under \`models:\``);
  return { model, effort: parseProfiles(agents).efforts[agent] ?? UNSAID };
}

const COSTS: Record<string, CostKind> = { plan_share: "plan", charge: "charge" };

/** What the dollars of `agents` are, by each one's `cost_kind:`: unknown unless every one says. */
export function parseCostKind(text: string, agents: readonly string[]): CostKind {
  const fields = agentFields(section(yamlLines(text), "agents"));
  const kinds = new Set(
    agents.map((agent) => COSTS[fields.get(agent)?.get("cost_kind") ?? ""] ?? "unknown"),
  );
  const [first = "unknown"] = kinds;
  if (kinds.has("unknown")) return "unknown";
  return kinds.size === 1 ? first : "mixed";
}

export async function readCostKind(file: string, agents: readonly string[]): Promise<CostKind> {
  return parseCostKind(await readFile(file, "utf8"), agents);
}

function parseBudgets(lines: YamlLine[]): RoutingTable["budgets"] {
  const budgets: RoutingTable["budgets"] = {};
  for (const line of lines) {
    if (line.key === null || line.indent !== 2 || !line.value?.startsWith("{")) continue;
    const { minutes, usd } = flowMap(line.value, `budget ${line.key}`);
    if (!(Number(minutes) > 0 && Number(usd) > 0)) {
      throw new Error(`${FILE}: budget ${line.key} needs {minutes: <n>, usd: <n>}`);
    }
    budgets[line.key] = { minutes: Number(minutes), usd: Number(usd) };
  }
  return budgets;
}

/** Each `- name: ...` item of `routing:` as its `key: value` lines. */
function ruleItems(lines: YamlLine[]): Record<string, string>[] {
  const items: Record<string, string>[] = [];
  for (const line of lines) {
    const item = line.key === null ? /^ {2}- ([\w.-]+): (.+)$/.exec(uncomment(line.raw)) : null;
    if (item?.[1] && item[2]) items.push({ [item[1]]: item[2] });
    else if (line.key !== null && line.indent === 4 && line.value && items.length) {
      (items.at(-1) as Record<string, string>)[line.key] = line.value;
    } else throw badYamlLine(FILE, line);
  }
  return items;
}

function toRule(item: Record<string, string>, models: RoutingTable["models"]): Rule {
  const where = `rule "${item.name}"`;
  const fail = (what: string) => new Error(`${FILE}: ${where} ${what}`);
  const known = (agent: string | undefined, model: string | undefined) => {
    const agentModels = agent && Object.hasOwn(models, agent) ? models[agent] : undefined;
    if (!agentModels) throw fail(`names agent "${agent}", not under agents:`);
    if (!model || !Object.hasOwn(agentModels, model)) {
      throw fail(`names model "${model}", not in ${agent}'s`);
    }
  };
  if (!item.match || !item.fallback) throw fail("needs match: and fallback: maps");
  const match = flowMap(item.match, where);
  const fallback = flowMap(item.fallback, where) as Rule["fallback"];
  if (Object.keys(match).some((key) => !MATCH_KEYS.includes(key as MatchKey))) {
    throw fail(`can match only ${MATCH_KEYS.join(", ")}`);
  }
  const asList = (value: string | string[]) => (Array.isArray(value) ? value : [value]);
  const levels: readonly string[] = EFFORTS;
  if (match.complexity && asList(match.complexity).some((level) => !levels.includes(level))) {
    throw fail(`can match complexity only on ${levels.join(", ")}`);
  }
  known(item.agent, item.model);
  known(fallback.agent, fallback.model);
  return {
    name: item.name as string,
    match: Object.fromEntries(Object.entries(match).map(([key, value]) => [key, asList(value)])),
    agent: item.agent as string,
    model: item.model as string,
    fallback: { agent: fallback.agent, model: fallback.model },
  };
}

export function parseRoutingTable(text: string): RoutingTable {
  const lines = yamlLines(text);
  const agents = section(lines, "agents");
  const models = parseModels(agents);
  const rules = ruleItems(section(lines, "routing")).map((item) => toRule(item, models));
  if (rules.length === 0) throw new Error(`${FILE} has no rules under \`routing:\``);
  const budgets = parseBudgets(section(lines, "budgets"));
  return { models, ...parseProfiles(agents), budgets, rules };
}

export async function readRoutingTable(file: string): Promise<RoutingTable> {
  return parseRoutingTable(await readFile(file, "utf8"));
}

/** What keeps runs inside their budgets: `budgets:` scalars and each agent's `concurrency:`. */
export interface RunLimits {
  /** A run is stopped at its soft minutes and dollars times this. */
  hard_multiplier: number;
  /** What a day may cost while the user has the daily limit on (API list-price dollars). */
  daily_cap_usd: number;
  /** Failed attempts after which a ticket goes back to the user. */
  max_failed_attempts: number;
  /** How many runs each agent may have at once. */
  concurrency: Record<string, number>;
}

const LIMIT_KEYS = ["hard_multiplier", "daily_cap_usd", "max_failed_attempts"] as const;

/** Each agent's `concurrency:`, by agent. */
function parseConcurrency(lines: YamlLine[]): Record<string, number> {
  const concurrency: Record<string, number> = {};
  let agent: string | undefined;
  for (const line of lines) {
    if (line.key !== null && line.indent === 2) agent = line.key;
    if (agent && line.key === "concurrency" && line.indent === 4) {
      concurrency[agent] = Number(line.value);
    }
  }
  return concurrency;
}

export function parseRunLimits(text: string): RunLimits {
  const lines = yamlLines(text);
  const scalars = new Map<string, number>();
  for (const line of section(lines, "budgets")) {
    if (line.key !== null && line.indent === 2) scalars.set(line.key, Number(line.value));
  }
  const limits = { concurrency: parseConcurrency(section(lines, "agents")) } as RunLimits;
  for (const key of LIMIT_KEYS) {
    const value = scalars.get(key);
    if (!(value !== undefined && value > 0)) {
      throw new Error(`${FILE}: budgets needs \`${key}: <number above 0>\``);
    }
    limits[key] = value;
  }
  return limits;
}

export async function readRunLimits(file: string): Promise<RunLimits> {
  return parseRunLimits(await readFile(file, "utf8"));
}

/** Each agent's `cost_kind:`, as its entry says it. */
export async function readCostKinds(file: string): Promise<Record<string, string | undefined>> {
  const agents = agentFields(section(yamlLines(await readFile(file, "utf8")), "agents"));
  return Object.fromEntries([...agents].map(([agent, fields]) => [agent, fields.get("cost_kind")]));
}

/** The `review:` section: which reviewer runs, how much it may spend, and how many fix rounds. */
export interface ReviewSettings {
  /** Whether the engine reviews on its own. Off, it starts no review and posts nothing. */
  enabled: boolean;
  /** A reviewer's name (engine/src/review/reviewers.ts). */
  adapter: string;
  /** How many `fix` verdicts go back to a worker; the next one goes to the user. */
  max_review_rounds: number;
  /** How many reviews may run at once. */
  concurrency: number;
  /** A review's budget by the ticket's size. */
  budgets: Record<string, Budget>;
}

export function parseReviewSettings(text: string): ReviewSettings {
  const lines = section(yamlLines(text), "review");
  const fields = new Map(
    lines.flatMap((line) =>
      line.key !== null && line.indent === 2 ? [[line.key, line.value]] : [],
    ),
  );
  const count = (key: string) => {
    const value = Number(fields.get(key));
    if (Number.isInteger(value) && value > 0) return value;
    throw new Error(`${FILE}: review needs \`${key}: <whole number above 0>\``);
  };
  const enabled = fields.get("enabled");
  if (enabled !== "true" && enabled !== "false") {
    throw new Error(`${FILE}: review needs \`enabled: <true or false>\``);
  }
  const adapter = fields.get("adapter");
  const budgets = parseBudgets(lines);
  if (!adapter) throw new Error(`${FILE}: review needs \`adapter: <reviewer>\``);
  if (!budgets.M) throw new Error(`${FILE}: review needs a budget for size M`);
  const [max_review_rounds, concurrency] = [count("max_review_rounds"), count("concurrency")];
  return { enabled: enabled === "true", adapter, max_review_rounds, concurrency, budgets };
}

export async function readReviewSettings(file: string): Promise<ReviewSettings> {
  return parseReviewSettings(await readFile(file, "utf8"));
}

/** A review's budget for a ticket of this size; one with none, or no budget of its own, gets M's. */
export const reviewBudget = ({ budgets }: ReviewSettings, size: string | null): Budget =>
  (size && Object.hasOwn(budgets, size) ? budgets[size] : budgets.M) as Budget;
