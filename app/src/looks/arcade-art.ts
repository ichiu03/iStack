// Arcade's small moving art, drawn as pixel rows: one character is one pixel. The buildings and the
// sky don't change, so they are pictures in app/static/looks/arcade/.
import { h, type VNode } from "../window/h.ts";

/** Each letter's class; its colour is in arcade.css, so a robot's body and trim can vary. */
const INKS = {
  k: "arc-ink",
  a: "arc-coat",
  b: "arc-visor",
  c: "arc-trim",
  y: "arc-gold",
  r: "arc-red",
} as const;

/** One path of every pixel drawn with `ink`. */
function pixels(rows: readonly string[], ink: string): string {
  return rows
    .flatMap((row, y) =>
      [...row.matchAll(new RegExp(`${ink}+`, "g"))].map(
        ({ index, 0: run }) => `M${index} ${y}h${run.length}v1h-${run.length}z`,
      ),
    )
    .join("");
}

function sprite(rows: readonly string[], className: string): VNode {
  const used = Object.entries(INKS).filter(([ink]) => rows.some((row) => row.includes(ink)));
  return h(
    "svg",
    {
      class: className,
      viewBox: `0 0 ${rows[0]?.length ?? 0} ${rows.length}`,
      "aria-hidden": "true",
      "shape-rendering": "crispEdges",
    },
    used.map(([ink, fill]) => h("path", { class: fill, d: pixels(rows, ink) })),
  );
}

const HATS = [
  [".......cc.......", ".......kk......."],
  ["..kk........kk..", "..kak......kak.."],
  ["...k...kk...k...", "...kckkcckkck..."],
] as const;

const ROBOT = [
  "...kkkkkkkkkk...",
  "..kaaaaaaaaaak..",
  "..kabbbbbbbbak..",
  "..kabkbbbbkbak..",
  "..kabkbbbbkbak..",
  "..kabbbbbbbbak..",
  "..kaaaaaaaaaak..",
  "...kkkkkkkkkk...",
  "..kkaaccccaakk..",
  ".kakaaccccaakak.",
  ".kakaaaaaaaakak.",
  "..kkkkkkkkkkkk..",
  "....kak..kak....",
  "....kkk..kkk....",
] as const;

const PAINTS = 5;

/** A ticket's own robot: the same hat and paint every time, from its number. */
export function robot(number: string): VNode {
  const n = Number(number.replace(/\D/g, "")) || 0;
  const hat = HATS[n % HATS.length] ?? HATS[0];
  return sprite([...hat, ...ROBOT], `arc-robot arc-paint-${n % PAINTS}`);
}

export const alfredFace = (className: string): VNode =>
  sprite([...HATS[0], ...ROBOT], `${className} arc-paint-alfred`);

const MARKS = {
  /** Over the selected ticket. */
  arrow: [".kkkkk.", ".kyyyk.", "kkyyykk", "kyyyyyk", ".kyyyk.", "..kyk..", "...k..."],
  /** It waits for the user. */
  bang: ["..kkk..", "..kyk..", "..kyk..", "..kyk..", "..kkk..", "..kyk..", "..kkk.."],
  stopped: ["..kkk..", "..krk..", "..krk..", "..krk..", "..kkk..", "..krk..", "..kkk.."],
  /** It is being built right now. */
  live: ["...kkk.", "..kyyk.", ".kyyk..", "kyyyyk.", ".kkyyk.", "..kyk..", "..kk..."],
} as const;

export type Mark = keyof typeof MARKS;

export const mark = (name: Mark): VNode => sprite(MARKS[name], `arc-mark arc-mark-${name}`);

/** A done item's box, by what its proof says. */
const BOXES = {
  none: "",
  proved: "M2 5h1v1h1v1h1v-1h1v-1h1v-1h1v-2h-1v1h-1v1h-1v1h-1v-1h-1v-1h-1z",
  unproven: "M4 2h2v4h-2zM4 7h2v1h-2z",
  loading: "M2 4h1v2h-1zM4 4h2v2h-2zM7 4h1v2h-1z",
} as const;

export const box = (state: keyof typeof BOXES): VNode =>
  h(
    "svg",
    {
      class: `arc-box arc-box-${state}`,
      viewBox: "0 0 10 10",
      "aria-hidden": "true",
      "shape-rendering": "crispEdges",
    },
    h("path", { class: "arc-ink", d: "M0 0h10v10h-10z" }),
    h("path", { class: "arc-box-fill", d: "M1 1h8v8h-8z" }),
    h("path", { class: "arc-box-sign", d: BOXES[state] }),
  );

const ICONS = {
  microphone: "M9 3h6v11H9zM5 11v7h14v-7M12 18v4",
  settings: "M3 7h9M18 7h3M12 4h6v6h-6zM3 17h3M12 17h9M6 14h6v6H6z",
  report: "M4 3h16v18H4zM8 8h8M8 12h8M8 16h4",
  close: "M5 5l14 14M19 5L5 19",
  chevron: "M4 8l8 8 8-8",
  away: "M7 17L18 6M9 6h9v9",
} as const;

export const icon = (name: keyof typeof ICONS): VNode =>
  h(
    "svg",
    { class: `arc-icon arc-icon-${name}`, viewBox: "0 0 24 24", "aria-hidden": "true" },
    h("path", { d: ICONS[name] }),
  );
