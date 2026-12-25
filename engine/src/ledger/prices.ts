// The price table (`.istack/prices.yaml`): USD per million tokens, keyed by model id, with the
// page the prices came from and the date they were checked. The engine has no YAML dependency, so
// this reads only the table's own fixed shape (through `yamlLines`) and rejects anything else, naming the line.
import { readFile } from "node:fs/promises";
import { badYamlLine, type YamlLine, yamlLines } from "../lines.ts";
import type { AttemptUsage } from "./claude-code.ts";
import type { Tokens } from "./ledger.ts";

export type Price = Record<keyof Tokens, number>;

export interface PriceTable {
  source: string;
  checked: string;
  models: Record<string, Price>;
}

const PRICE_FIELDS: (keyof Tokens)[] = [
  "input",
  "output",
  "cache_read",
  "cache_write_5m",
  "cache_write_1h",
];

const FILE = ".istack/prices.yaml";
const DEFAULT_PATH = new URL("../../../.istack/prices.yaml", import.meta.url);

export async function loadPrices(path: string | URL = DEFAULT_PATH): Promise<PriceTable> {
  return parsePrices(await readFile(path, "utf8"));
}

/** `load`, asked once: the table it answers is kept, but never that it couldn't, so the next one asks again. */
export function keptPrices(load: () => Promise<PriceTable>): () => Promise<PriceTable> {
  let kept: Promise<PriceTable> | undefined;
  return () => {
    kept ??= load().catch((error) => {
      kept = undefined;
      throw error;
    });
    return kept;
  };
}

interface ParseState {
  top: Record<string, string>;
  models: Record<string, Record<string, number>>;
  model: Record<string, number> | null;
}

/** Files one line into the table; false if it doesn't fit the table's shape. */
function addLine(state: ParseState, line: YamlLine): boolean {
  if (line.key === null) return false;
  const { indent, key, value } = line;
  if (indent === 0) {
    state.top[key] = value ?? "";
    return true;
  }
  if (indent === 2 && value === undefined) {
    state.model = state.models[key] = {};
    return true;
  }
  const price = Number(value ?? "x");
  if (indent !== 4 || !state.model || !Number.isFinite(price)) return false;
  state.model[key] = price;
  return true;
}

export function parsePrices(text: string): PriceTable {
  const state: ParseState = { top: {}, models: {}, model: null };
  for (const line of yamlLines(text)) {
    if (!addLine(state, line)) throw badYamlLine(FILE, line);
  }
  return checkTable(state.top, state.models);
}

function checkTable(top: Record<string, string>, models: Record<string, Record<string, number>>) {
  const { source, checked } = top;
  if (!source || !checked) throw new Error(".istack/prices.yaml needs `source` and `checked`");
  if (!Object.keys(models).length) throw new Error(".istack/prices.yaml names no model");
  for (const [id, price] of Object.entries(models)) {
    const missing = PRICE_FIELDS.filter((field) => !(field in price));
    const extra = Object.keys(price).filter(
      (field) => !PRICE_FIELDS.includes(field as keyof Tokens),
    );
    if (missing.length || extra.length) {
      throw new Error(
        `.istack/prices.yaml: ${id} must have exactly ${PRICE_FIELDS.join(", ")}; missing ${missing.join(", ") || "none"}, unexpected ${extra.join(", ") || "none"}`,
      );
    }
  }
  return { source, checked, models: models as Record<string, Price> };
}

/** Dollar cost of the tokens used per model. A model missing from the table is an error. */
export function costUsd(table: PriceTable, byModel: Record<string, Tokens>): number {
  let total = 0;
  for (const [model, tokens] of Object.entries(byModel)) {
    const price = Object.hasOwn(table.models, model) ? table.models[model] : undefined;
    if (!price) {
      throw new Error(
        `No price for model "${model}" in .istack/prices.yaml. Add it from the published price page; the ledger never guesses.`,
      );
    }
    for (const field of PRICE_FIELDS) total += (tokens[field] * price[field]) / 1_000_000;
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}

/**
 * What work that is going has cost so far, for the daily limit: a model missing from the table counts as the
 * dearest there is, so that it can't pass the limit unseen. The ledger keeps to `costUsd`.
 */
export function costSoFar(table: PriceTable, byModel: Record<string, Tokens>): number {
  const all = Object.values(table.models).toSorted((a, b) => b.output - a.output);
  const dearest = all[0];
  if (!dearest) return costUsd(table, byModel);
  const unknown = Object.keys(byModel).filter((model) => !Object.hasOwn(table.models, model));
  const models = { ...table.models, ...Object.fromEntries(unknown.map((one) => [one, dearest])) };
  return costUsd({ ...table, models }, byModel);
}

/** What an attempt used, priced: the figures both a ledger row and a benchmark result carry. */
export interface PricedUsage {
  models: string[];
  effort: string[];
  tokens: Tokens;
  usd: number;
  started_at: string;
  ended_at: string;
  wall_clock_s: number;
  sessions: string[];
}

export function priceUsage(table: PriceTable, used: AttemptUsage): PricedUsage {
  return {
    models: used.models,
    effort: used.effort,
    tokens: used.tokens,
    usd: costUsd(table, used.byModel),
    started_at: used.startedAt,
    ended_at: used.endedAt,
    wall_clock_s: (Date.parse(used.endedAt) - Date.parse(used.startedAt)) / 1000,
    sessions: used.sessions,
  };
}
