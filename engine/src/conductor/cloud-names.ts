// What a cloud run's sealed files are called, on GitHub's machine and as artifacts, for the three that must
// agree: the job that writes one (cloud-job.ts), what sends it on the way (cloud-send.ts), and the engine
// that fetches it (cloud-run.ts).
import { join } from "node:path";

/** The sealed file's name, which is also its artifact's: one per attempt of a run. */
export const resultName = (attempt: number) => `cloud-run-${attempt}.sealed`;

/** The names it is sent by while the run works, one after the other. */
export const savedNames = (attempt: number) => [
  `cloud-run-${attempt}-a.sealed`,
  `cloud-run-${attempt}-b.sealed`,
];

/** Where the job says that a small pull request is in what it saved: the save's number. */
export const sendNowFile = (folder: string) => join(folder, "send-now");
