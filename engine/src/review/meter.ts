// What one headless question to claude has cost so far, from the stream it answers in (`stream-json` with
// `--include-partial-messages`): each message's start says what it read, and its later `message_delta`s how
// much it has written. The daily limit counts it as it goes. A builder's run is counted from its transcripts
// instead, as it has helpers (conductor/live-spend.ts).
import { dirname, join } from "node:path";
import { type Entry, Totals } from "../ledger/claude-code.ts";
import { costSoFar, keptPrices, loadPrices, type PriceTable } from "../ledger/prices.ts";
import { registryPath } from "../registry.ts";

type Message = NonNullable<Entry["message"]>;

/** The parts of a line of the stream that say what a message used. */
interface Line {
  type?: string;
  event?: { type?: string; message?: Message; usage?: Message["usage"] };
  message?: Message;
}

/** The price table of the package the engine runs from. */
const ownPrices = keptPrices(() =>
  loadPrices(join(dirname(registryPath(import.meta.dirname)), "prices.yaml")),
);

/** The message a line begins, or has whole. */
function messageOf({ type, event, message }: Line): Message | undefined {
  if (event?.type === "message_start") return event.message;
  return type === "assistant" ? message : undefined;
}

/** Tells `spent` the dollars so far each time a line changes them; `prices` is iStack's own table by default. */
export function meter(
  spent: (usd: number) => void,
  prices: () => Promise<PriceTable> = ownPrices,
): (line: string) => void {
  const said = new Map<string, Message>();
  const table = prices();
  table.catch(() => {}); // said below, once there is something to price
  let current: string | undefined;
  let last = 0;
  let failed = false;
  const tell = async () => {
    const totals = new Totals(undefined, true);
    for (const message of said.values()) totals.add({ type: "assistant", message });
    const usd = costSoFar(await table, totals.byModel);
    if (usd <= last) return;
    last = usd;
    spent(usd);
  };
  const take = (line: string): boolean => {
    const { event, ...rest } = JSON.parse(line) as Line;
    const message = messageOf({ event, ...rest });
    if (message?.id && message.usage) {
      current = message.id;
      if (!said.has(current)) said.set(current, message);
      return true;
    }
    const at = said.get(current ?? "");
    if (event?.type !== "message_delta" || !event.usage || !at) return false;
    said.set(current as string, { ...at, usage: { ...at.usage, ...event.usage } });
    return true;
  };
  return (line) => {
    try {
      if (!take(line)) return;
    } catch {
      return; // not one of its events
    }
    // Its result says what it cost in the end, so all that is lost is the count while it goes on.
    tell().catch((error: Error) => {
      if (!failed) console.error(`istack engine: can't count what claude costs: ${error.message}`);
      failed = true;
    });
  };
}
