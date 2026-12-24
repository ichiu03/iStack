// A git pack from another machine, looked over before git unpacks it here: git builds each object
// whole in memory, and a pack of a few kilobytes can ask for gigabytes (a delta says how big its
// result is, in a few bytes, and copies the same bytes again and again). This reads what every
// object says it comes to, inflating no more than that, and refuses a pack over the limit. git
// still judges the objects themselves (`index-pack --strict`).
// The format: https://git-scm.com/docs/gitformat-pack
import { inflateSync } from "node:zlib";

/** The most a run's objects may come to unpacked: what the secret scan can read (isolation.ts). */
export const UNPACKED_BYTES = 64 * 1024 * 1024;

const BROKEN = "the run's commits aren't in a pack git can read";
const OFFSET_DELTA = 6;
const NAMED_DELTA = 7;
const HASH_BYTES = 20;

/** A pack being read: the bytes, and how far it has got. */
class Reader {
  readonly #bytes: Buffer;
  at = 12;

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  byte(): number {
    const value = this.#bytes[this.at];
    if (value === undefined) throw new Error(BROKEN);
    this.at += 1;
    return value;
  }

  /** git's number of 7 bits a byte, lowest first, going on from `value` at `scale`. */
  size(value = 0, scale = 1): number {
    let [sum, unit, more] = [value, scale, true];
    while (more) {
      if (unit > Number.MAX_SAFE_INTEGER / 256) throw new Error(BROKEN);
      const byte = this.byte();
      sum += (byte & 127) * unit;
      unit *= 128;
      more = byte > 127;
    }
    return sum;
  }

  /** Inflates what is here to exactly `size` bytes, and moves past it. */
  inflate(size: number): Buffer {
    try {
      const how = { info: true, maxOutputLength: Math.max(size, 1) };
      const from = this.#bytes.subarray(this.at, -HASH_BYTES);
      const got = inflateSync(from, how) as unknown as {
        buffer: Buffer;
        engine: { bytesWritten: number };
      };
      if (got.buffer.length !== size) throw new Error(BROKEN);
      this.at += got.engine.bytesWritten;
      return got.buffer;
    } catch {
      throw new Error(BROKEN);
    }
  }
}

/** Reads one object; answers its size unpacked (a delta's: its result's). */
function objectSize(pack: Reader, most: number): number {
  const first = pack.byte();
  const type = (first >> 4) & 7;
  const size = first > 127 ? pack.size(first & 15, 16) : first & 15;
  if (size > most) return size;
  if (type === OFFSET_DELTA) while (pack.byte() > 127); // where its base is
  if (type === NAMED_DELTA) pack.at += HASH_BYTES;
  const body = pack.inflate(size);
  if (type !== OFFSET_DELTA && type !== NAMED_DELTA) return size;
  const delta = new Reader(body);
  delta.at = 0;
  delta.size(); // its base's
  return Math.max(size, delta.size());
}

/** Throws unless `pack` is a whole pack whose objects come to at most `most` bytes unpacked. */
export function checkPack(pack: Buffer, most = UNPACKED_BYTES): void {
  const header = pack.length >= 12 + HASH_BYTES && pack.toString("latin1", 0, 4) === "PACK";
  if (!header || pack.readUInt32BE(4) !== 2) throw new Error(BROKEN);
  const reader = new Reader(pack);
  let total = 0;
  for (let left = pack.readUInt32BE(8); left > 0; left -= 1) {
    total += objectSize(reader, most);
    if (total > most) {
      throw new Error(`the run's commits unpack to over ${most / 1024 / 1024} MB`);
    }
  }
  if (reader.at !== pack.length - HASH_BYTES) throw new Error(BROKEN);
}
