// The price table (`.istack/prices.yaml`): USD per million tokens, keyed by model id, with the
// page the prices came from and the date they were checked. The engine has no YAML dependency, so
// this reads only the table's own fixed shape and rejects anything else, naming the line.
import { readFile } from "node:fs/promises";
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

const DEFAULT_PATH = new URL("../../../.istack/prices.yaml", import.meta.url);

export async function loadPrices(path: string | URL = DEFAULT_PATH): Promise<PriceTable> {
  return parsePrices(await readFile(path, "utf8"));
}

function badLine(number: number, raw: string): Error {
  return new Error(`.istack/prices.yaml line ${number}: can't read "${raw.trim()}"`);
}

/** A `key: value` line split into its indent, key and value; null for blanks and comments. */
function splitLine(raw: string, number: number) {
  const line = raw.replace(/(^|\s)#.*$/, "").trimEnd();
  if (line === "") return null;
  const match = /^( {0,4})([\w.-]+):(?: (.+))?$/.exec(line);
  if (!match) throw badLine(number, raw);
  const [, indent = "", key = "", value] = match;
  return { indent: indent.length, key, value };
}

interface ParseState {
  top: Record<string, string>;
  models: Record<string, Record<string, number>>;
  model: Record<string, number> | null;
}

/** Files one line into the table; false if it doesn't fit the table's shape. */
function addLine(state: ParseState, line: NonNullable<ReturnType<typeof splitLine>>): boolean {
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
  for (const [index, raw] of text.split("\n").entries()) {
    const line = splitLine(raw, index + 1);
    if (line && !addLine(state, line)) throw badLine(index + 1, raw);
  }
  return checkTable(state.top, state.models);
}

function checkTable(top: Record<string, string>, models: Record<string, Record<string, number>>) {
  const { source, checked } = top;
  if (!source || !checked) throw new Error(".istack/prices.yaml needs `source` and `checked`");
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
