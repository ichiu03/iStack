export const PROOF_FILE = "proof.json";
export interface ProofFile {
  file: string;
  kind: "video" | "picture" | "output";
  says: string;
}
export interface Proof {
  v: 1;
  name: string;
  at: string;
  commit: string;
  changed: boolean;
  steps: { line: string; ok: boolean; answer: string }[];
  ok: boolean;
  files: ProofFile[];
}
