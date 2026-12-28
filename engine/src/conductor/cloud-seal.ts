// The sealed file a cloud run hands its work back in. The repo is public, so its Actions logs and
// artifacts are too: the job (cloud-job.ts) encrypts everything it returns to a public key the
// engine made for that run, and only the engine holds the other half. X25519 with a key of the
// job's own per file, HKDF-SHA256, AES-256-GCM. The header is readable and says only which run it
// is from; it is authenticated with the rest. Sealing hides and protects the work; it doesn't say
// who made it (anyone with the public key can seal), so what is inside is still untrusted, and the
// engine takes a file only from the run it started (cloud-run.ts).
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";

const MAGIC = "istack-cloud-1";
const TAG_BYTES = 16;

/** The run a sealed file is from: GitHub's id for it, its attempt, and the engine's own request. */
export interface RunIdentity {
  run: number;
  attempt: number;
  request: string;
}

/** A run's own keys: the public one goes to the job, the private one never leaves the engine. */
export function newKeys(): { publicKey: string; privateKey: string } {
  const pair = generateKeyPairSync("x25519");
  return {
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

/** An X25519 public key from its base64; anything else throws. */
export function readPublicKey(base64: string): KeyObject {
  const der = Buffer.from(base64, "base64");
  const key = createPublicKey({ key: der, type: "spki", format: "der" });
  if (key.asymmetricKeyType !== "x25519") throw new Error("not an X25519 key");
  return key;
}

const spki = (key: KeyObject) => key.export({ type: "spki", format: "der" });
/** Which key a file is sealed to, so a wrong key is told from a changed file. */
const fingerprint = (key: KeyObject) =>
  createHash("sha256").update(spki(key)).digest("hex").slice(0, 32);

/** The file's one-time key, from both sides' shared secret and both public keys. */
function fileKey(own: KeyObject, other: KeyObject, sender: KeyObject, recipient: KeyObject) {
  const shared = diffieHellman({ privateKey: own, publicKey: other });
  const salt = Buffer.concat([spki(sender), spki(recipient)]);
  return Buffer.from(hkdfSync("sha256", shared, salt, MAGIC, 32));
}

/** `text` sealed to `publicKey` as a file of three ASCII lines: the magic, the header, the rest. */
export function seal(text: string, publicKey: string, from: RunIdentity): string {
  const recipient = readPublicKey(publicKey);
  const sender = generateKeyPairSync("x25519");
  const iv = randomBytes(12);
  const header = JSON.stringify({
    run: from.run,
    attempt: from.attempt,
    request: from.request,
    to: fingerprint(recipient),
    sender: spki(sender.publicKey).toString("base64"),
    iv: iv.toString("base64"),
  });
  const key = fileKey(sender.privateKey, recipient, sender.publicKey, recipient);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(`${MAGIC}\n${header}`));
  const body = [cipher.update(text, "utf8"), cipher.final(), cipher.getAuthTag()];
  return `${MAGIC}\n${header}\n${Buffer.concat(body).toString("base64")}\n`;
}

const MALFORMED = "the run's result isn't a sealed file";

/** A sealed file's header and encrypted bytes; anything not exactly that shape throws. */
function parts(file: string) {
  const [magic, header = "", body = "", end, ...more] = file.split("\n");
  const bytes = Buffer.from(body, "base64");
  const shaped = magic === MAGIC && end === "" && more.length === 0;
  if (!shaped || bytes.length < TAG_BYTES || bytes.toString("base64") !== body) {
    throw new Error(MALFORMED);
  }
  try {
    const fields = JSON.parse(header) as Record<string, unknown>;
    const iv = Buffer.from(String(fields.iv), "base64");
    if (iv.length !== 12) throw new Error("bad iv");
    return { header, fields, iv, sender: readPublicKey(String(fields.sender)), bytes };
  } catch {
    throw new Error(MALFORMED);
  }
}

/** Opens a sealed file from the run `expected`, or throws why it is refused. */
export function open(file: string, privateKey: string, expected: RunIdentity): string {
  const { header, fields, iv, sender, bytes } = parts(file);
  for (const name of ["run", "attempt", "request"] as const) {
    if (fields[name] !== expected[name]) {
      const got = JSON.stringify(fields[name])?.slice(0, 80);
      throw new Error(
        `the result is from another run: its ${name} is ${got}, not ${expected[name]}`,
      );
    }
  }
  const der = Buffer.from(privateKey, "base64");
  const own = createPrivateKey({ key: der, type: "pkcs8", format: "der" });
  const recipient = createPublicKey(own);
  if (fields.to !== fingerprint(recipient)) {
    throw new Error("the result is sealed to another key than this run's");
  }
  try {
    const key = fileKey(own, sender, sender, recipient);
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(`${MAGIC}\n${header}`));
    decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
    const text = [decipher.update(bytes.subarray(0, -TAG_BYTES)), decipher.final()];
    return Buffer.concat(text).toString("utf8");
  } catch {
    throw new Error("the result was changed after the run sealed it");
  }
}

/** `bytes` encrypted to a key of their own, which goes to the job as an input, never with them. */
export function lock(bytes: Buffer): { file: Buffer; key: string } {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  const file = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  return { file, key: key.toString("base64") };
}

/** What `lock` was given; throws when the file or the key isn't the one it made. */
export function unlock(file: Buffer, key: string): Buffer {
  const iv = file.subarray(0, 12);
  const own = Buffer.from(key, "base64");
  const decipher = createDecipheriv("aes-256-gcm", own, iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(file.subarray(-TAG_BYTES));
  return Buffer.concat([decipher.update(file.subarray(12, -TAG_BYTES)), decipher.final()]);
}
