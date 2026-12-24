import { outbox } from "./claude-worker.ts";
/** Where a run's proofs go, a folder each; its commands have it as $EVIDENCE. */
export const evidenceDir = (log: string) => `${outbox(log)}/evidence`;
