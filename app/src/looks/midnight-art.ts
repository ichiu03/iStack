// Midnight's drawings: the dial, the light on its rim, and the small line icons.
// Units are the design's (1280 by 800); the CSS scales 800 of them to the window's height.
import { h, type VNode } from "../window/h.ts";

const stops = (list: [offset: string, color: string, opacity?: string][]) =>
  list.map(([offset, color, opacity]) =>
    h("stop", { offset, "stop-color": color, "stop-opacity": opacity }),
  );

const down = (id: string, y2: string, ...list: Parameters<typeof stops>[0]) =>
  h(
    "linearGradient",
    { id, gradientUnits: "userSpaceOnUse", x1: "0", y1: "0", x2: "0", y2 },
    stops(list),
  );

const glow = (id: string, r: string, squash: string | null, ...list: Parameters<typeof stops>[0]) =>
  h(
    "radialGradient",
    {
      ...{ id, gradientUnits: "userSpaceOnUse", cx: "430", cy: "380", r },
      gradientTransform: squash,
    },
    stops(list),
  );

const picture = (name: string, ...children: VNode[]) =>
  h("svg", { class: name, viewBox: "0 0 1280 800", "aria-hidden": "true" }, ...children);

/** The rim is only its left half: to the right the face runs on, however wide the window is. */
const rim = (r: number, stroke: string, width: string, opacity: string | null = null) =>
  h("path", {
    ...{ d: `M1190 ${380 - r}A${r} ${r} 0 0 0 1190 ${380 + r}`, fill: "none", stroke },
    ...{ "stroke-width": width, "stroke-opacity": opacity },
  });

/** The dial the ticket is written on. */
export const dial = (): VNode =>
  picture(
    "dial",
    h(
      "defs",
      null,
      down("midnight-face", "800", ["0", "#172231"], ["1", "#0C131C"]),
      down("midnight-rim", "800", ["0", "#25364A"], ["1", "#141E2A"]),
    ),
    h("path", {
      d: "M1190 -380A760 760 0 0 0 1190 1140H6000V-380Z",
      fill: "url(#midnight-face)",
    }),
    rim(754, "url(#midnight-rim)", "12"),
    rim(747.5, "#070B10", "1", ".55"),
    rim(760, "#B4D2F0", "1", ".2"),
  );

/**
 * The light on the rim. `key` changes with what it points at, so it swings in again; null when
 * there is nothing to point at.
 */
export const light = (key: string | null): VNode =>
  h(
    "div",
    { class: key === null ? "light idle" : "light", "aria-hidden": "true" },
    h(
      "div",
      { class: "swing", key: key ?? "none" },
      picture(
        "beam",
        h(
          "defs",
          null,
          down(
            "midnight-sweep",
            "760",
            ["0", "#9CC6EC", "0"],
            [".28", "#A9CFF1", ".3"],
            [".43", "#D3E8FB", ".8"],
            [".5", "#FAFDFF"],
            [".57", "#D3E8FB", ".8"],
            [".72", "#A9CFF1", ".3"],
            ["1", "#9CC6EC", "0"],
          ),
          glow(
            "midnight-spill",
            "430",
            null,
            ["0", "#A5CDF1", ".24"],
            [".3", "#8DBAE3", ".1"],
            [".65", "#7FAEDB", ".03"],
            ["1", "#7FAEDB", "0"],
          ),
          glow(
            "midnight-outer",
            "300",
            "translate(0 285) scale(1 .25)",
            ["0", "#A5CDF1", ".2"],
            [".5", "#8DBAE3", ".06"],
            ["1", "#7FAEDB", "0"],
          ),
          h(
            "filter",
            { id: "midnight-soft", x: "-60%", y: "-6%", width: "220%", height: "112%" },
            h("feGaussianBlur", { stdDeviation: "8" }),
          ),
        ),
        // What reaches out over the list, towards the row.
        h("path", {
          class: "reach",
          d: "M433.7 305L130 305L130 455L433.7 455A760 760 0 0 1 433.7 305Z",
          fill: "url(#midnight-outer)",
        }),
        h("circle", { cx: "1190", cy: "380", r: "760", fill: "url(#midnight-spill)" }),
        h("path", {
          ...{ d: "M537 3A754 754 0 0 0 537 757", fill: "none", stroke: "url(#midnight-sweep)" },
          ...{ "stroke-opacity": ".28", "stroke-width": "12" },
        }),
        h("path", {
          d: "M531.8 0A760 760 0 0 0 531.8 760A800.1 800.1 0 0 1 531.8 0Z",
          ...{ fill: "url(#midnight-sweep)", "fill-opacity": ".6", filter: "url(#midnight-soft)" },
        }),
        h("path", {
          d: "M531.8 0A760 760 0 0 0 531.8 760A790 790 0 0 1 531.8 0Z",
          fill: "url(#midnight-sweep)",
        }),
      ),
    ),
  );

const ICONS = {
  tick: ["M3.5 10.5l4.5 4.5L17 5"],
  ring: ["M10 2a8 8 0 1 0 0 16a8 8 0 1 0 0-16"],
  /** Not proved: an open ring with a stroke through it. */
  gap: ["M10 2a8 8 0 1 0 0 16a8 8 0 1 0 0-16", "M6.5 10h7"],
  spin: ["M10 3a7 7 0 1 1-7 7"],
  stop: ["M10 2.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15", "M10 6.2v4.6", "M10 13.7v.1"],
  close: ["M5 5l10 10M15 5L5 15"],
  open: ["M5.5 8l4.5 4.5L14.5 8"],
  shut: ["M5.5 12.5L10 8l4.5 4.5"],
  away: ["M7 13L14 6M8.5 6H14v5.5"],
  mic: [
    "M10 2a2.8 2.8 0 0 1 2.8 2.8v4a2.8 2.8 0 0 1-5.6 0v-4A2.8 2.8 0 0 1 10 2",
    "M4 9.6a6 6 0 0 0 12 0M10 15.6V18",
  ],
  report: ["M4.5 2.5h11v15h-11z", "M7.5 6.5h5M7.5 10h5M7.5 13.5h2.5"],
  sliders: [
    "M2.5 6.4H10M15.4 6.4h2.1M2.5 13.6h2.1M10 13.6h7.5",
    "M12.7 4a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8",
    "M7.3 11.2a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8",
  ],
} satisfies Record<string, string[]>;

export type Icon = keyof typeof ICONS;

/** A line icon in the colour of its text; decoration only, so its button or text must say it. */
export const icon = (name: Icon): VNode =>
  h(
    "svg",
    {
      key: name,
      class: `icon ${name}`,
      viewBox: "0 0 20 20",
      "aria-hidden": "true",
      preserveAspectRatio: "xMinYMid",
    },
    ICONS[name].map((d) => h("path", { d })),
  );
