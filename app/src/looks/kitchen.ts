// The kitchen look: a restaurant kitchen where tickets are order slips. On the rail they need the
// user, on the stove they are being worked on, at the pass they are ready to try, and on the
// spike they have shipped. Markup only; its CSS is app/static/looks/kitchen.css, and its art and
// fonts are in app/static/looks/kitchen/.

import type { Category } from "../../../engine/src/api.ts";
import { type Child, h, type VNode } from "../window/h.ts";
import type { Act, Card, Group, LookModule, Panel, View } from "../window/view.ts";
import { IDS } from "../window/view.ts";
import { autopilotPill } from "./autopilot-parts.ts";
import { callCard } from "./call-parts.ts";
import { groupBox, groupHeading, parts } from "./group-parts.ts";
import { drawBar, drawPanel } from "./kitchen-panels.ts";
import { art, button } from "./kitchen-parts.ts";
import { drawTicket } from "./kitchen-ticket.ts";
import { repoName } from "./repo-name.ts";

export const kitchen: LookModule = {
  id: "kitchen",
  render: (view, act) =>
    h(
      "main",
      { class: "k-window", "data-testid": IDS.window, "data-look": view.look },
      h(
        "div",
        { class: "k-room" },
        ...["k-wall", "k-shade", "k-counter", "k-rail k-steel"].map(art),
        h(
          "div",
          { class: "k-stage" },
          drawRail(view, act),
          drawTicket(view, act),
          drawStations(view, act),
          !BOARDS.has(view.panel) && callCard(view.call, act, "k-soft"),
          drawPanel(view, act),
        ),
        drawBar(view, act),
      ),
    ),
};

/** The top rail's own things: the name, how the engine is, and one notice. */
function drawRail(view: View, act: Act): Child[] {
  const { status, notice } = view;
  return [
    h(
      "header",
      { key: "header", class: "k-sign" },
      h("span", { class: "k-name" }, "iStack"),
      repoName(view, act, "k-repo"),
      autopilotPill(view, act),
      status &&
        h(
          "p",
          {
            "data-testid": IDS.status,
            "data-state": status.state,
            class: "k-status",
            role: "status",
          },
          h("span", { class: "k-clip", title: status.text }, status.text),
        ),
    ),
    notice &&
      h(
        "div",
        {
          ...{ key: "notice", "data-testid": IDS.notice, class: "k-notice" },
          ...{ "data-tone": notice.tone, "data-long": notice.text.length > 90 },
          "data-choice": Boolean(notice.other),
        },
        h("p", { role: "status", title: notice.text }, h("span", { class: "k-clip" }, notice.text)),
        notice.action !== null &&
          button(IDS.noticeAction, notice.action, () => act({ do: "notice" }), {
            ...{ key: notice.action, class: "k-notice-act" },
          }),
        notice.other &&
          button(IDS.noticeOther, notice.other, () => act({ do: "notice", other: true }), {
            ...{ key: notice.other, class: "k-notice-act" },
          }),
      ),
  ];
}

function drawStations(view: View, act: Act): Child[] {
  const [rail, ...line] = parts(view.groups, (group) => drawGroup(group, view, act));
  return [rail, art("k-shelf k-steel"), h("div", { key: "line", class: "k-line" }, line)];
}

/** What an empty station says. The pass says where the finished ones are, when it isn't there. */
const emptyWords = ({ category, elsewhere }: Group): string =>
  elsewhere
    ? `${elsewhere} finished, waiting for you on the rail under Needs you.`
    : EMPTY[category];
const EMPTY: Record<Category, string> = {
  needs_yes: "Nothing on the rail needs you.",
  working: "Nothing on the stove.",
  ready: "Nothing at the pass now.",
  shipped: "Nothing on the spike yet.",
};

/** The most slips a station shows whole; with more they become rows that scroll. */
const WHOLE: Record<Category, number> = { needs_yes: 3, working: 1, ready: 1, shipped: 0 };

/** The panels that cover every station while they are open. */
const BOARDS = new Set<Panel | null>(["results", "log", "decisions", "report"]);

function drawGroup(group: Group, view: View, act: Act): VNode {
  const { category, label, count, cards } = group;
  const fit = cards.length > WHOLE[category] ? "rows" : "whole";
  return groupBox(
    group,
    {
      ...{ class: "k-group", "data-busy": cards.length > 0 },
      inert: BOARDS.has(view.panel), // or Tab would walk through what the board hides
    },
    groupHeading(
      group,
      "k-plate",
      act,
      label,
      h("span", { "data-testid": IDS.groupCount, class: "k-count" }, count),
    ),
    drawArt(group),
    h(
      "div",
      { class: "k-hang" },
      category === "shipped" && drawResultsSlip(view, act),
      cards.length === 0 &&
        (view.ticket || !view.status) && // else nobody can say yet that it is empty
        h("p", { key: "empty", class: "k-empty" }, emptyWords(group)),
      cards.length > 0 &&
        h(
          "ul",
          { key: "slips", class: "k-slips", "data-fit": fit },
          cards.map((card) => h("li", { key: card.id }, drawSlip(card, act))),
        ),
    ),
  );
}

function drawSlip(card: Card, act: Act): VNode {
  // A tag that only repeats the line would say it twice.
  const line = card.line === card.tag ? null : card.line;
  const { agent } = card;
  return h(
    "button",
    {
      ...{ type: "button", class: "k-slip", "data-tone": card.tone },
      title: agent === null ? card.title : `${card.title}\n${agent} is on it`,
      ...{ "data-testid": IDS.card, "data-ticket": card.id },
      "aria-current": card.selected ? "true" : null,
      onclick: () => act({ do: "select", ticket: card.id }),
    },
    h(
      "span",
      { class: "k-slip-paper" },
      h("span", { class: "k-slip-number" }, card.number),
      h("span", { class: "k-slip-open", "aria-hidden": "true" }, card.selected && "Open"),
      h("span", { class: "k-slip-title" }, card.title),
      h(
        "span",
        { class: "k-slip-foot" },
        agent !== null && h("span", { class: "k-cook", "data-testid": IDS.cardAgent }, agent),
        card.place && h("span", { class: "k-place", "data-testid": IDS.cardPlace }, card.place),
        line !== null && h("span", { class: "k-slip-line" }, line),
        card.tag !== null && h("span", { class: "k-slip-tag" }, card.tag),
      ),
    ),
  );
}

function drawResultsSlip({ panel }: View, act: Act): VNode {
  const open = panel === "results";
  return button(IDS.openResults, "See the results", () => act({ do: "panel", panel: "results" }), {
    ...{ key: "results", class: "k-results-slip", "aria-expanded": String(open) },
  });
}

/** What stands under a station: a pot on the stove, a plate under the lamp, or the spike. */
function drawArt({ category, count, cards }: Group): Child {
  const on = cards.length > 0;
  if (category === "working") {
    return [on && art("k-steam"), on && art("k-flame"), art("k-stove")];
  }
  if (category === "ready") {
    return [...(on ? ["k-glow", "k-beam", "k-lamp", "k-dish"] : ["k-lamp k-lamp-off"]).map(art)];
  }
  return category === "shipped" ? drawSpike(Math.min(count, 18)) : null;
}

/** The spike, with a slip on it for each shipped ticket, up to what fits. */
function drawSpike(slips: number): VNode {
  const papers = Array.from({ length: slips }, (_, i) => {
    const x = 104 + ([0, 5, -4, 3, -6, 2][i % 6] ?? 0);
    const turn = [-2, 3, -4, 1, 5, -1, 2][i % 7] ?? 0;
    return h(
      "g",
      { transform: `translate(${x} ${162 - i * 6}) rotate(${turn}) skewX(-28)` },
      h("path", { d: "M-52-12.5H52v25H-52z", fill: "url(#kitchen-slip)" }),
      h("path", { d: "M-52-12.5h11v25h-11z", fill: "#7fc4f5" }),
      h("path", { d: "M-52 12H52", stroke: "#a99f8c", "stroke-width": "1.5" }),
    );
  });
  const stop = (offset: string, color: string) => h("stop", { offset, "stop-color": color });
  const across = (id: string, ...stops: VNode[]) => h("linearGradient", { id }, stops);
  return h(
    "svg",
    { class: "k-spike", viewBox: "0 0 208 204", "aria-hidden": "true" },
    h(
      "defs",
      null,
      across("kitchen-slip", stop("0", "#ddd5c4"), stop(".7", "#fffdf6")),
      across("kitchen-pin", stop("0", "#6f7c78"), stop("1", "#fff")),
      across("kitchen-foot", stop("0", "#67736f"), stop(".7", "#eef3f1"), stop("1", "#a6b2ae")),
    ),
    h("ellipse", { cx: "98", cy: "187", rx: "62", ry: "13", fill: "#10201c", opacity: ".4" }),
    h("ellipse", { cx: "104", cy: "181", rx: "56", ry: "14", fill: "#56625e" }),
    h("ellipse", { cx: "104", cy: "176", rx: "56", ry: "14", fill: "url(#kitchen-foot)" }),
    h("rect", { x: "102", y: "2", width: "4", height: "174", rx: "2", fill: "url(#kitchen-pin)" }),
    papers,
  );
}
