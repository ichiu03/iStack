// The evidence files a pull request names as proof, against those iStack kept of what its ticket's runs
// showed (conductor/evidence-kept.ts), in plain code: whether a video is there at all is nobody's word.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ShownKind } from "../api.ts";
import { lines, section } from "./markdown.ts";

/** The category of the engine's own finding that the proof the user wants to see wasn't handed in. */
export const PROOF_ASKED = "proof";

/** What a proof is called, and its files of each kind, as `prove.ts` leaves them: `<proof>/<file>`. */
export const PROOF_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const FILE_NAMES: Record<ShownKind, RegExp> = {
  video: /^[\w-]{1,60}\.webm$/,
  picture: /^[\w-]{1,60}\.png$/,
  output: /^[\w-]{1,60}\.txt$/,
};

/** A path that ends like a video, a picture or an output; no part of a pattern such as `<name>/video.webm`. */
const PATH = /(?<![\w$.~/<>*-])[\w$.~/-]*[\w-]\.(?:webm|mp4|mov|png|txt)\b/gi;
/** The folder a run's commands leave them in, by any path to it. */
const FOLDER = /^(?:.*\/)?(?:\$EVIDENCE|evidence)\//;
const VIDEO = /\.(?:webm|mp4|mov)$/i;

const isProofFile = (path: string) => {
  const [name = "", file = "", ...more] = path.split("/");
  const known = Object.values(FILE_NAMES).some((one) => one.test(file));
  return PROOF_NAME.test(name) && known && more.length === 0;
};

/**
 * The evidence files some text names: `<proof>/<file>`, any video, and `output.txt`. Another picture is one
 * of CI's, and another text a file of the repo's.
 */
export function shownNames(text: string): string[] {
  const paths = [...text.matchAll(PATH)].map(([path]) => path.replace(FOLDER, ""));
  return [
    ...new Set(paths.filter((one) => isProofFile(one) || VIDEO.test(one) || one === "output.txt")),
  ];
}

/** Whether a file so named is one of those kept, `<proof>/<file>` each; its name alone is enough. */
export const isKept = (name: string, kept: readonly string[]): boolean =>
  kept.some((one) => one === name || (!name.includes("/") && one.endsWith(`/${name}`)));

const PARTS = ["## Done criteria and proof", "## Screenshots or video"];

/** Those a pull request's body names as its proof: in the parts for that, or anywhere when it has neither. */
export function namedAsProof(body: string): string[] {
  const parts = PARTS.map((heading) => section(body, heading));
  const all = parts.every((one) => one === null) ? [lines(body)] : parts;
  return shownNames(all.flatMap((one) => one ?? []).join("\n"));
}

/** What the engine knows of the evidence files a pull request names. */
export interface ShownFacts {
  /** What was kept of the ticket's runs. */
  kept: string[];
  /** Named as proof and not kept, so nobody made them. */
  missing: string[];
}

const isIn = (folder: string, name: string) =>
  !name.split("/").includes("..") &&
  stat(join(folder, name)).then(
    (info) => info.isFile(),
    () => false,
  );

/**
 * The files `body` names as its proof against those `kept`. A file of the repo's, in either of its `versions`,
 * or one of the pictures CI took (`inCi`, asked only when that matters) is no evidence file.
 */
export async function shownFacts(
  body: string,
  kept: string[],
  versions: string[],
  inCi: () => Promise<string[]>,
): Promise<ShownFacts> {
  const missing: string[] = [];
  for (const name of namedAsProof(body).filter((one) => !isKept(one, kept))) {
    const inRepo = await Promise.all(versions.map((version) => isIn(version, name)));
    if (!inRepo.includes(true)) missing.push(name);
  }
  const pictures = missing.some((name) => name.endsWith(".png")) ? await inCi() : [];
  return { kept, missing: missing.filter((name) => !pictures.includes(name)) };
}
