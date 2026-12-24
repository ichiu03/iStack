// What a cloud run is sent that a workflow's inputs can't hold (GitHub takes 65,535 characters in all):
// a long brief, an earlier try's saved work, and the conversation to go on with, which also holds the
// account's email. It waits for the job as a blob in the repo's git store that no branch points at,
// locked with a key made for it alone (`lock`). The repo is public, so anyone given the blob's id could
// read those bytes: the id and the key go to the job as inputs. GitHub's API gives a run without them, and
// the job prints none; whether the run's own page shows them isn't proven (architecture, "Runs in the cloud").
import { rm, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Gh } from "../gh.ts";
import { type Check, checked, orNull } from "./cloud-result.ts";
import { lock, unlock } from "./cloud-seal.ts";
import { MOST_BYTES } from "./conversations.ts";
import { PUSH_LIMITS } from "./isolation.ts";

export interface Parcel {
  /** The brief, when it is too long for an input. */
  brief: string | null;
  /** The whole brief, for when Claude Code can't go on with `conversation`. */
  afresh: string | null;
  /** The conversation to go on with. */
  conversation: string | null;
  /** An earlier try's saved work (SAVED_TAG): its commit, and a git pack of it in base64. */
  saved: { commit: string; pack: string } | null;
}

/** The most a parcel may weigh, locked. */
export const PARCEL_BYTES = 30 * 1024 * 1024;
/** The most it may come to unpacked, on the job's machine. */
const UNPACKED = 2 * (MOST_BYTES + PUSH_LIMITS.bytes);

export function pack(parcel: Parcel): { file: Buffer; key: string } {
  return lock(gzipSync(JSON.stringify(parcel)));
}

const isText: Check = (value) => typeof value === "string";
const isSaved: Check = (value) =>
  typeof value === "object" && Object.values(value ?? {}).every(isText);

export function unpack(file: Buffer, key: string): Parcel {
  const text = gunzipSync(unlock(file, key), { maxOutputLength: UNPACKED }).toString();
  return checked<Parcel>("parcel", JSON.parse(text), {
    ...{ brief: orNull(isText), afresh: orNull(isText), conversation: orNull(isText) },
    saved: orNull(isSaved),
  });
}

/**
 * Leaves a locked parcel on GitHub for the job; answers the blob's id. `at` is where the call's body
 * may stand for a moment: gh takes one that long only from a file.
 */
export async function send(gh: Gh, repo: string, file: Buffer, at: string): Promise<string> {
  await writeFile(at, JSON.stringify({ content: file.toString("base64"), encoding: "base64" }), {
    mode: 0o600,
  });
  try {
    const args = ["api", "-X", "POST", `repos/${repo}/git/blobs`, "--input", at, "--jq", ".sha"];
    const sha = (await gh(args)).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub gave no id for what it was sent");
    return sha;
  } finally {
    await rm(at, { force: true });
  }
}
