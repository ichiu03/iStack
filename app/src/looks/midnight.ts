// The midnight look: markup only. Its CSS is app/static/looks/midnight.css. Every ticket is a notch
// on the rim of a dial, and a light on the rim points at the selected one.

import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type Card,
  type Group,
  IDS,
  type LookModule,
  type Panel,
  type View,
} from "../window/view.ts";
import { changing, field, filedNews } from "./alfred-parts.ts";
import { autopilotPill } from "./autopilot-parts.ts";
import { callCard } from "./call-parts.ts";
import { groupBox, groupHeading, parts } from "./group-parts.ts";
import { dial, icon, light } from "./midnight-art.ts";
import { page, sheet } from "./midnight-panels.ts";
import { button } from "./midnight-parts.ts";
import { ticketPage } from "./midnight-ticket.ts";
import { repoName } from "./repo-name.ts";
import { openReport } from "./report-parts.ts";

/** What a row of the list is, beside a row. */
interface Row {
  /** The light points at its notch. */
  lit: boolean;
  /** It stays in sight under its heading until the list is scrolled to it. */
  kept?: boolean;
}

/** One line of the list and its notch on the rim. */
const row = (key: string, { lit, kept }: Row, inside: VNode): VNode =>
  h(
    "li",
    { key, class: `row${lit ? " lit" : ""}${kept ? " kept" : ""}` },
    inside,
    h("span", { class: "notch", "aria-hidden": "true" }),
  );

const card = (one: Card, is: Row, act: Act): VNode =>
  row(
    one.id,
    is,
    button(
      IDS.card,
      `card ${one.tone}`,
      () => act({ do: "select", ticket: one.id }),
      {
        ...{ "data-ticket": one.id, "aria-current": one.selected ? "true" : null },
        title: [one.title, one.line, one.agent && `${one.agent} is on it`]
          .filter(Boolean)
          .join("\n"),
      },
      h("span", { class: "name" }, one.title),
      h(
        "span",
        { class: "line" },
        h("span", { class: "number" }, one.number),
        one.agent !== null &&
          h("span", { class: "agent", "data-testid": IDS.cardAgent }, one.agent),
        one.place && h("span", { class: "place", "data-testid": IDS.cardPlace }, one.place),
        one.tag !== null && h("span", { class: "tag" }, one.tag),
        one.line !== one.tag && h("span", { class: "says" }, one.line),
      ),
    ),
  );

const resultsRow = (view: View, act: Act): VNode => {
  const open = view.panel === "results";
  const from = view.results.windows.find((one) => one.on);
  const span = from && `${from.id === "all" ? "" : "last "}${from.label.toLowerCase()}`;
  return row(
    "results",
    { lit: open },
    button(
      IDS.openResults,
      "card",
      () => act({ do: "panel", panel: "results" }),
      { "aria-expanded": String(open) },
      h("span", { class: "name" }, span ? `Results, ${span}` : "Results"),
    ),
  );
};

/** Whether a group keeps its first ticket in sight: each part below the first does, finished work once. */
const keeps = ({ category }: Group, { groups }: View): boolean =>
  category === "working" ||
  category === "ready" ||
  (category === "shipped" && !groups.some((one) => one.category === "ready" && one.cards.length));

const group = (one: Group, view: View, act: Act): VNode =>
  groupBox(
    one,
    { class: "group" },
    groupHeading(
      one,
      "head",
      act,
      h("span", { class: "count", "data-testid": IDS.groupCount }, one.count),
      h("span", null, one.label),
    ),
    !one.cards.length &&
      one.elsewhere &&
      h(
        "p",
        { key: "elsewhere", class: "elsewhere" },
        `${one.elsewhere} finished, waiting for you under Needs you`,
      ),
    h(
      "ul",
      null,
      one.category === "shipped" && resultsRow(view, act),
      one.cards.map((each, i) => {
        const lit = each.selected && view.panel !== "results";
        return card(each, { lit, kept: i === 0 && keeps(one, view) }, act);
      }),
    ),
  );

const notice = ({ notice: one }: View, act: Act): Child =>
  one &&
  h(
    "div",
    {
      ...{ key: "notice", class: `notice ${one.tone}` },
      ...{ "data-testid": IDS.notice, role: "status" },
    },
    icon("stop"),
    h("p", null, one.text),
    one.action !== null &&
      button(IDS.noticeAction, "soft small", () => act({ do: "notice" }), {}, one.action),
    one.other &&
      button(
        ...([IDS.noticeOther, "soft small", () => act({ do: "notice", other: true }), {}] as const),
        one.other,
      ),
  );

/** No ticket: either there are none, or the engine hasn't said yet, and then its status says so. */
const nothing = ({ status }: View): VNode =>
  h(
    "div",
    { key: "nothing", class: "nothing" },
    status && status.text.length > 110
      ? h("h2", { class: "failure" }, status.text)
      : h("h2", { class: "title" }, status ? status.text : "Nothing here yet"),
    !status &&
      h("p", { class: "goal" }, "Tell Alfred what you want. His tickets wait here for your yes."),
  );

const stage = (view: View, act: Act): VNode => {
  const over = page(view, act);
  return h(
    "main",
    { class: "stage" },
    notice(view, act),
    h(
      "div",
      { key: "face", class: "face" },
      view.ticket ? ticketPage(view.ticket, Boolean(over), act) : !over && nothing(view),
      over,
    ),
  );
};

const bar = (all: View, act: Act): VNode => {
  const { bar: view, alfred, panel } = all;
  const toggle = (which: Panel) => () => act({ do: "panel", panel: which });
  return h(
    "form",
    {
      ...{ class: "bar", "data-testid": IDS.bar, "aria-label": "Alfred" },
      onsubmit: (event: Event) => {
        event.preventDefault();
        act({ do: "send" });
      },
    },
    alfred.phase !== "idle" &&
      button(
        IDS.openAlfred,
        `soft alfred ${alfred.phase}`,
        toggle("alfred"),
        { key: "alfred", "aria-expanded": String(panel === "alfred"), title: alfred.status },
        h("span", { class: "dot", "aria-hidden": "true" }),
        "Alfred",
      ),
    changing(all, act, "changing", icon("close")),
    field(all, act, {
      "aria-label": "Tell Alfred what you want",
      "aria-describedby": view.dictate.hint === null ? null : "midnight-dictate-hint",
    }),
    h(
      "button",
      {
        ...{ key: "send", type: "submit", "data-testid": IDS.send, class: "soft send" },
        disabled: view.busy || !view.canSend,
      },
      "Send",
    ),
    button(
      IDS.dictate,
      "soft round",
      () => act({ do: "dictate" }),
      { key: "mic", "aria-label": view.dictate.label, title: view.dictate.label },
      icon("mic"),
    ),
    openReport(all, act, "soft round", icon("report")),
    button(
      IDS.openSettings,
      "soft round",
      toggle("settings"),
      {
        ...{ key: "settings", "aria-label": "Settings", title: "Settings" },
        "aria-expanded": String(panel === "settings"),
      },
      icon("sliders"),
    ),
    filedNews(all, act, "filed-news"),
    view.dictate.hint !== null &&
      h(
        "p",
        {
          ...{ key: "hint", id: "midnight-dictate-hint", class: "hint" },
          "data-testid": IDS.dictateHint,
        },
        view.dictate.hint,
      ),
  );
};

export const midnight: LookModule = {
  id: "midnight",
  render: (view, act) =>
    h(
      "div",
      { class: "midnight", "data-testid": IDS.window, "data-look": view.look },
      dial(),
      light(view.panel === "results" ? "results" : (view.ticket?.id ?? null)),
      h(
        "header",
        { class: "brand" },
        h("h1", null, "iStack"),
        repoName(view, act, "repo", icon("away")),
        autopilotPill(view, act),
        view.status &&
          h(
            "p",
            {
              ...{ "data-testid": IDS.status, "data-state": view.status.state, role: "status" },
              title: view.status.text,
            },
            view.status.text,
          ),
      ),
      h(
        "nav",
        { class: "list", "aria-label": "Tickets" },
        parts(view.groups, (one) => group(one, view, act)),
      ),
      callCard(view.call, act, "soft small"),
      stage(view, act),
      sheet(view, act),
      bar(view, act),
    ),
};
