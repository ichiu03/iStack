// What a cloud run's sealed files are called, on GitHub's machine and as artifacts, for the three that must
// agree: the job that writes one (cloud-job.ts), what sends it on the way (cloud-send.ts), and the engine
// that fetches it (cloud-run.ts).
import { join } from "node:path";

/** The sealed file's name, which is also its artifact's: one per attempt of a run. */
export const resultName = (attempt: number) => `cloud-run-${attempt}.sealed`;

/** What it is sent by while the run works, the `n`th name of it, and which names those are. */
export const savedName = (attempt: number, n: number) => `cloud-run-${attempt}-s${n}.sealed`;
export const isSavedName = (attempt: number, name: string) =>
  new RegExp(`^cloud-run-${attempt}-s\\d{1,4}\\.sealed$`).test(name);

/**
 * In seconds, unless the step says otherwise (.github/actions/send-saves/action.yml, which names the same):
 * from one upload's start to the next, when there is anything new, and when a small pull request is in it; how
 * long one may take before it is given up; and how long after one that failed it is tried again, once and when
 * they follow one another. docs/architecture.md says what a machine that is lost then takes along.
 */
export const SEND_SECONDS = { every: 240, soon: 30, limit: 45, again: 15, later: 60 };

/** Where the job says that a small pull request is in what it saved: the save's number. */
export const sendNowFile = (folder: string) => join(folder, "send-now");
