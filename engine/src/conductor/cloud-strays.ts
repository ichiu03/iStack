// The runs GitHub was asked for and hadn't listed when their ticket's run ended (`stray` in cloud-kept.ts):
// looked for until GitHub lists one, which is then stopped, or it is too late for it to start one.
import type { Gh } from "../gh.ts";
import { forgetRun, type KeptRun } from "./cloud-kept.ts";
import { cancelRun, findRuns, LATE_MS } from "./cloud-run.ts";

/**
 * One look for a stray: answers whose it was and what all its runs count for, once nothing more can come
 * of it; null while something may. Throws while GitHub can't say.
 */
export async function endStray(gh: Gh, folder: string, kept: KeptRun) {
  const { stray, asked, request, run, extra } = kept;
  if (!stray) return null;
  const known = run ? [run, ...extra] : [];
  const runs = await findRuns(gh, stray.repo, request.request_id);
  const more = runs.filter((one) => !known.includes(one));
  for (const one of more) await cancelRun(gh, stray.repo, one);
  const late = Date.now() - Date.parse(asked?.at ?? "") > LATE_MS;
  if (!more.length && !late) return null;
  await forgetRun(folder, stray);
  return { ...stray, usd: Number(request.usd) * Math.max(1, known.length + more.length) };
}
