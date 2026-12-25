// A video of an app's page, for people to watch: Chromium's own pictures of the page as it changes, each
// with the step it was taken in written under it and held long enough to read, made into a WebM by another
// page of a Chromium (video-page.html). So it needs no program the app doesn't have, and works the same on
// a Mac and in the sandbox of a GitHub machine, where nothing can be installed and no display is there.
import { setTimeout as sleep } from "node:timers/promises";
import type { CDPSession, Page } from "@playwright/test";

/** One picture: when it was taken, in ms since the video began, and what was being done. */
export interface Frame {
  at: number;
  jpeg: string;
  words: string;
  /** Where the mouse was pressed, as a part of the page's width and height. */
  spot: { x: number; y: number } | null;
}

/** A piece of the encoded video, as the page of video-window.mjs answers it. */
export interface Chunk {
  at: number;
  key: boolean;
  data: string;
}

/** A longer one is cut: evidence is meant to be watched, and has a size limit. */
const MOST_MS = 3 * 60_000;
/** The last picture stays this long, so what came of the last step can be read. */
const LAST_MS = 1500;
/** How long a page may take to let go of the film. */
const CUT_MS = 3000;
const BATCH = 20;
/** What is said, and where the mouse was pressed, each stay at least this long: steps take far less. */
const HOLD_MS = 700;

/** The frames as they are shown: as filmed, but no step goes by faster than a person can read it. */
export function readable(frames: readonly Frame[]): Frame[] {
  let [later, from] = [0, 0];
  return frames.map((frame, i) => {
    const before = frames[i - 1];
    if (before && (before.words !== frame.words || !before.spot !== !frame.spot)) {
      later += Math.max(0, HOLD_MS - (frame.at + later - from));
      from = frame.at + later;
    }
    return { ...frame, at: frame.at + later };
  });
}

/** What `work` gives, or that it didn't end in time. */
export async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  const over = new AbortController();
  const late = sleep(Math.max(0, ms), undefined, { signal: over.signal }).then(() => {
    throw new Error("it didn't end in the time there is for it: the page may hang");
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    over.abort();
    late.catch(() => {}); // stopped, now that nobody waits
  }
}

/** A page of its own that has video-page.html open, and what closes it. */
export interface Studio {
  page: Page;
  close(): Promise<void>;
}

/** The page that makes the video. */
export const STUDIO = `${import.meta.dirname}/video-page.html`;

/** Films a page from `follow` to `stop`; `say` sets the words under the pictures. */
export class Film {
  readonly #frames: Frame[] = [];
  #began = 0;
  #words = "";
  #spot: Frame["spot"] = null;
  #session: CDPSession | undefined;

  /** From `follow` to `stop`. */
  #on = false;
  /** The changes of page asked for so far. */
  #turning: Promise<void> = Promise.resolve();

  /** Films `page`, and any tab it opens for as long as that is there: what a person would look at. */
  async follow(page: Page): Promise<void> {
    this.#on = true;
    page.context().on("page", (tab) => {
      this.#turn(tab);
      tab.once("close", () => this.#turn(page));
    });
    await this.#start(page);
  }

  /** One after another; a page that is gone by its turn is left out. */
  #turn(page: Page): void {
    this.#turning = this.#turning.then(async () => {
      if (!this.#on || page.isClosed()) return;
      await this.#cut();
      await this.#start(page).catch(() => {}); // it went meanwhile
    });
  }

  async #start(page: Page): Promise<void> {
    this.#began ||= Date.now();
    const session = await page.context().newCDPSession(page);
    this.#session = session;
    session.on("Page.screencastFrame", ({ data, sessionId }) => {
      this.#add(data);
      session.send("Page.screencastFrameAck", { sessionId }).catch(() => {}); // the window closed
    });
    const as = { format: "jpeg", quality: 80, maxWidth: 1280, maxHeight: 1280 } as const;
    await session.send("Page.startScreencast", as);
  }

  #add(jpeg: string): void {
    const at = Date.now() - this.#began;
    if (at < MOST_MS) this.#frames.push({ at, jpeg, words: this.#words, spot: this.#spot });
  }

  /** What is done from here on, and where on the page. Shown on the picture as it is now, too. */
  say(words: string, spot: Frame["spot"] = null): void {
    this.#words = words;
    this.#spot = spot;
    const last = this.#frames.at(-1);
    if (last) this.#add(last.jpeg);
  }

  async stop(): Promise<void> {
    this.#on = false;
    await this.#turning;
    await this.#cut();
  }

  async #cut(): Promise<void> {
    // The window closed first, or its page hangs, and then answers nothing more.
    if (this.#session) await inTime(this.#session.detach(), CUT_MS).catch(() => {});
    this.#session = undefined;
  }

  /** The video, made in a studio; null when nothing was ever drawn. */
  async video(studio: () => Promise<Studio>): Promise<Buffer | null> {
    const filmed = readable(this.#frames);
    const last = filmed.at(-1);
    if (!last) return null;
    const frames = [...filmed, { ...last, at: last.at + LAST_MS }];
    const { page, close } = await studio();
    try {
      const size = await page.evaluate((jpeg) => window.film.begin(jpeg), last.jpeg);
      const chunks: Chunk[] = [];
      for (let i = 0; i < frames.length; i += BATCH) {
        const some = frames.slice(i, i + BATCH);
        chunks.push(...(await page.evaluate((batch) => window.film.add(batch), some)));
      }
      chunks.push(...(await page.evaluate(() => window.film.end())));
      return webm(chunks, size, last.at + LAST_MS);
    } finally {
      await close();
    }
  }
}

declare global {
  interface Window {
    film: {
      begin(jpeg: string): Promise<{ width: number; height: number }>;
      add(frames: Frame[]): Promise<Chunk[]>;
      end(): Promise<Chunk[]>;
    };
  }
}

/** A number as WebM writes it, in as few bytes as it takes. */
function bytes(value: number): Buffer {
  const hex = value.toString(16);
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex");
}

/** One element: its id, how long it is (always in eight bytes), and what is in it. */
function element(id: number, ...content: (Buffer | string | number)[]): Buffer {
  const body = Buffer.concat(
    content.map((one) =>
      typeof one === "number" ? bytes(one) : typeof one === "string" ? Buffer.from(one) : one,
    ),
  );
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE((1n << 56n) | BigInt(body.length));
  return Buffer.concat([bytes(id), size, body]);
}

function float(value: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeDoubleBE(value);
  return out;
}

/** The chunks as a WebM file: https://www.matroska.org/technical/elements.html */
export function webm(
  chunks: readonly Chunk[],
  { width, height }: { width: number; height: number },
  ms: number,
): Buffer {
  const head = element(
    0x1a45dfa3,
    ...[element(0x4286, 1), element(0x42f7, 1), element(0x42f2, 4), element(0x42f3, 8)],
    ...[element(0x4282, "webm"), element(0x4287, 2), element(0x4285, 2)],
  );
  const names = [element(0x4d80, "iStack"), element(0x5741, "iStack")];
  const info = element(
    0x1549a966,
    element(0x2ad7b1, 1_000_000),
    element(0x4489, float(ms)),
    ...names,
  );
  const video = element(0xe0, element(0xb0, width), element(0xba, height));
  const track = [element(0xd7, 1), element(0x73c5, 1), element(0x83, 1), element(0x86, "V_VP8")];
  const tracks = element(0x1654ae6b, element(0xae, ...track, video));
  // One for each picture that stands alone, so a player can jump to it.
  const clusters: Buffer[] = [];
  for (let i = 0; i < chunks.length; ) {
    const from = chunks[i]?.at ?? 0;
    const next = chunks.findIndex((one, j) => j > i && one.key);
    const end = next < 0 ? chunks.length : next;
    const blocks = chunks.slice(i, end).map(({ at, key, data }) => {
      const start = Buffer.from([0x81, 0, 0, key ? 0x80 : 0]);
      start.writeInt16BE(at - from, 1);
      return element(0xa3, start, Buffer.from(data, "base64"));
    });
    clusters.push(element(0x1f43b675, element(0xe7, from), ...blocks));
    i = end;
  }
  return Buffer.concat([head, element(0x18538067, info, tracks, ...clusters)]);
}
