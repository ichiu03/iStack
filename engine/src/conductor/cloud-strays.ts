// The runs that may still work on GitHub though their ticket's run has ended (`stray` in cloud-kept.ts):
// GitHub was asked for more than it had listed, or no longer showed one it had named. Looked for until as
// many as it was asked for are found and stopped, or it is too late for any to be there.
import type { Gh } from "../gh.ts";
import { forgetRun, type KeptRun, keepRun } from "./cloud-kept.ts";
import { cancelRun, findRuns, LATE_MS } from "./cloud-run.ts";

/**
 * One look for a run's strays: answers whose they were, what all its runs found so far count for, and
 * whether nothing more can come of it. Throws while GitHub can't say.
 */
export async function endStray(gh: Gh, folder: string, kept: KeptRun) {
  const { stray, asked, request } = kept;
  if (!stray) return null;
  const { since, loose, ...of } = stray;
  const known = kept.run ? [kept.run, ...kept.extra] : [];
  /** Has GitHub stop them; answers those it took no stop of. */
  const stop = async (runs: number[]) => {
    const heard = await Promise.all(
      runs.map((run) =>
        cancelRun(gh, of.repo, run).then(
          () => true,
          () => false,
        ),
      ),
    );
    return runs.filter((_, i) => !heard[i]);
  };
  const working = await stop(loose); // first, whatever GitHub lists
  const listed = await findRuns(gh, of.repo, request.request_id);
  const more = listed.filter((one) => !known.includes(one));
  working.push(...(await stop(more)));
  const all = [...known, ...more];
  // One that worked may go on for hours; one GitHub was only asked for starts within the day or never.
  const from = loose.length ? since : (asked?.at ?? since);
  const late = Date.now() - Date.parse(from) > LATE_MS;
  const over = late || (!working.length && all.length >= (asked?.times ?? 0));
  if (over) await forgetRun(folder, of);
  else if (more.length || working.length !== loose.length) {
    const [run = null, ...extra] = all;
    await keepRun(folder, of, { ...kept, run, extra, stray: { ...stray, loose: working } });
  }
  return { ...of, usd: Number(request.usd) * Math.max(1, all.length), over };
}
