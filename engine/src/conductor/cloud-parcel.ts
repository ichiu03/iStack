// What a cloud run is sent: all it is asked, its brief first, an earlier try's saved work, and the
// conversation to go on with, which also holds the account's email. It waits for the job as a blob in the
// repo's git store that no branch points at, encrypted with a key made for it alone (`lock`). The repo is
// public and a run's inputs aren't secret, so that key goes with it sealed to the job's own key, whose
// private half only the job with the real login has (CLOUD_JOB_KEY, a secret of `istack-agents`).
import { rm, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Gh } from "../gh.ts";
import {
  type Check,
  type CloudInputs,
  type CloudRequest,
  checked,
  checkRequest,
  orNull,
} from "./cloud-result.ts";
import { ask } from "./cloud-run.ts";
import { lock, open, seal, unlock } from "./cloud-seal.ts";
import { MOST_BYTES } from "./conversations.ts";
import { PUSH_LIMITS } from "./isolation.ts";

export interface Parcel {
  request: CloudRequest;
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

/** What its sealed key says it is from: the request, before there is a run. */
const before = (request: string) => ({ run: 0, attempt: 0, request });

/** The parcel encrypted, and its key sealed to the job's public one. */
export function pack(parcel: Parcel, jobKey: string): { file: Buffer; key: string } {
  const { file, key } = lock(gzipSync(JSON.stringify(parcel)));
  const sealed = seal(key, jobKey, before(parcel.request.request_id));
  return { file, key: Buffer.from(sealed).toString("base64") };
}

const isText: Check = (value) => typeof value === "string";
const isSaved: Check = (value) =>
  typeof value === "object" && Object.values(value ?? {}).every(isText);

/** The job's key doesn't open a parcel's: it isn't the other half of the one the engine has. */
export class OtherKey extends Error {}

const openKey = ({ parcel_key, request_id }: CloudInputs, privateKey: string) => {
  try {
    return open(Buffer.from(parcel_key, "base64").toString(), privateKey, before(request_id));
  } catch (error) {
    throw new OtherKey((error as Error).message);
  }
};

/** Opens the parcel the inputs name, with the job's private key; OtherKey when that isn't its. */
export function unpack(file: Buffer, inputs: CloudInputs, privateKey: string): Parcel {
  const key = openKey(inputs, privateKey);
  const text = gunzipSync(unlock(file, key), { maxOutputLength: UNPACKED }).toString();
  const parcel = checked<Parcel>("parcel", JSON.parse(text), {
    request: (value) => checkRequest(value).request_id === inputs.request_id,
    ...{ afresh: orNull(isText), conversation: orNull(isText), saved: orNull(isSaved) },
  });
  return { ...parcel, request: checkRequest(parcel.request) };
}

/**
 * Leaves an encrypted parcel on GitHub for the job; answers the blob's id. `at` is where the call's body
 * may stand for a moment: gh takes one that long only from a file.
 */
export async function send(gh: Gh, repo: string, file: Buffer, at: string): Promise<string> {
  await writeFile(at, JSON.stringify({ content: file.toString("base64"), encoding: "base64" }), {
    mode: 0o600,
  });
  try {
    const args = ["-X", "POST", `repos/${repo}/git/blobs`, "--input", at, "--jq", ".sha"];
    const sha = (await ask(gh, ...args)).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub gave no id for what it was sent");
    return sha;
  } finally {
    await rm(at, { force: true });
  }
}
