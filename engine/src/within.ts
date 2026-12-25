// The engine's last wait: for what it is doing as it is told to stop, and no longer than a while.
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Waits until each of `waits` has ended, well or not, or `ms` have gone by; answers the names of those that
 * haven't. One that never ends holds nothing up past that.
 */
export async function within(
  ms: number,
  waits: Record<string, Promise<unknown>>,
): Promise<string[]> {
  const left = new Set(Object.keys(waits));
  const all = Object.entries(waits).map(([name, wait]) =>
    wait.catch(() => {}).then(() => left.delete(name)),
  );
  const over = new AbortController();
  await Promise.race([
    Promise.all(all),
    sleep(ms, undefined, { signal: over.signal }).catch(() => {}),
  ]);
  over.abort();
  return [...left];
}
