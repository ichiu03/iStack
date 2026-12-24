import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeGh, issue, FAKE_REPO as R, world } from "../../test-support/github-fake.ts";
import { manyRules } from "../../test-support/many-rules.ts";
import type { RunIssue } from "../../test-support/worker-fake.ts";
import { EFFORTS, type Effort, type Ticket } from "../src/api.ts";
import {
  decideRoute,
  explainRoute,
  macNeed,
  type RoutingInput,
  requeue,
  routeTickets,
  unavailableAgents,
} from "../src/conductor/route.ts";
import {
  MIGRATIONS,
  openStore,
  type TicketFacts,
  type TicketStore,
} from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";
import { ghPath } from "../src/gh.ts";
import { parseRepo, parseRoutingTable, readRegistry, readRoutingTable } from "../src/registry.ts";

const REGISTRY = resolve(import.meta.dirname, "../../.istack/agents.yaml");
const T0 = new Date("2026-12-17T10:00:00.000Z");
const T1 = new Date("2026-12-17T11:00:00.000Z");
const OPUS = "claude-opus-5-5";

const facts = (number: number, over: Partial<TicketFacts> = {}): TicketFacts => ({
  repo: R,
  number,
  title: `Issue ${number}`,
  type: "feature",
  risk: "medium",
  size: "M",
  github: "open",
  filed_at: "2026-12-01T00:00:00Z",
  complexity: null,
  ...over,
});

type Labels = Pick<Ticket, "type" | "risk" | "size" | "complexity">;
const labels = (
  type: string | null,
  risk: string | null,
  size: string | null,
  complexity: string | null = null,
): Labels => ({ type, risk, size, complexity });

/** The repo's own routing table; `unavailable` maps an agent to why it can't take work. */
async function input(unavailable: Record<string, string> = {}): Promise<RoutingInput> {
  const table = await readRoutingTable(REGISTRY);
  return { table, unavailable: new Map(Object.entries(unavailable)) };
}

/** A table with several rules, every agent available. */
const several = (): RoutingInput => ({ table: manyRules(), unavailable: new Map() });

describe("routing rules, one row per rule of a table with several (all agents available)", () => {
  const rows: [string, Labels, string, string, string][] = [
    ["high-risk-to-strongest", labels("feature", "high", "M"), "claude-code", OPUS, "risk high"],
    ["research-to-claude", labels("research", "low", "M"), "claude-code", OPUS, "type research"],
    ["small-mechanical-to-cheap", labels("docs", "low", "S"), "codex", "sol", "type docs, size S"],
    ["migration-to-codex", labels("migration", "low", "M"), "codex", "astra", "type migration"],
    ["default", labels("feature", "medium", "M"), "claude-code", OPUS, "any ticket"],
  ];
  it.each(rows)("%s", (rule, ticket, agent, model, facts) => {
    const { state, route } = decideRoute(ticket, several());
    expect(state).toBe("awaiting_approval");
    expect(route).toMatchObject({ agent, model });
    expect(route.reason).toContain(`${facts}`);
    expect(route.reason).toMatch(new RegExp(`→ [\\w-]+/\\w+ \\(rule ${rule}\\); fallback `));
  });

  it("takes the first matching rule: a high-risk S docs ticket goes to the strongest", () => {
    const { route } = decideRoute(labels("docs", "high", "S"), several());
    expect(route.reason).toContain("(rule high-risk-to-strongest)");
  });

  it("matches every field of a rule: a medium-risk migration falls through to default", () => {
    const { route } = decideRoute(labels("migration", "medium", "M"), several());
    expect(route.reason).toContain("(rule default)");
  });

  it("gives the budget for the ticket's size", async () => {
    expect(decideRoute(labels("feature", "low", "S"), await input()).route).toMatchObject({
      minutes: 45,
      usd: 10,
    });
    expect(decideRoute(labels("feature", "low", "M"), await input()).route).toMatchObject({
      minutes: 120,
      usd: 25,
    });
  });
});

describe("fallbacks", () => {
  it("sends a ticket whose agent has no adapter to the fallback, and says so", () => {
    const real = unavailableAgents(
      [
        { name: "claude-code", enabled: true },
        { name: "codex", enabled: true },
      ],
      {},
    );
    const { state, route } = decideRoute(labels("docs", "low", "S"), {
      ...several(),
      unavailable: real,
    });
    expect(state).toBe("awaiting_approval");
    expect(route).toMatchObject({ agent: "claude-code", model: OPUS, effort: "medium" });
    expect(route.reason).toBe(
      "type docs, size S → codex/cheap (rule small-mechanical-to-cheap); codex has no adapter yet" +
        " → fallback claude-code/default; effort medium (no complexity set); budget 45 min, $10",
    );
  });

  it("sends a ticket whose agent is switched off in settings to the fallback", async () => {
    const off = unavailableAgents([{ name: "claude-code", enabled: true }], {
      "claude-code": false,
    });
    expect(off.get("claude-code")).toBe("claude-code is switched off in settings");
    const { route } = decideRoute(labels("feature", "medium", "M"), {
      ...(await input()),
      unavailable: new Map([...off]),
    });
    expect(route.agent).toBe("codex");
    expect(route.reason).toContain(
      "(rule default); claude-code is switched off in settings → fallback codex/default",
    );
  });

  it("says an agent off in the registry is off there, unless settings switch it on", () => {
    const devin = [{ name: "devin", enabled: false }];
    expect(unavailableAgents(devin, {}).get("devin")).toBe("devin is off in the registry");
    // Switched on, it still has no adapter in v1.
    expect(unavailableAgents(devin, { devin: true }).get("devin")).toBe("devin has no adapter yet");
    expect(unavailableAgents([{ name: "claude-code", enabled: true }], {}).size).toBe(0);
  });

  it("sends the ticket to the user when the agent and its fallback are both unavailable", async () => {
    const { state, route } = decideRoute(
      labels("feature", "medium", "M"),
      await input({
        "claude-code": "claude-code is switched off in settings",
        codex: "codex has no adapter yet",
      }),
    );
    expect(state).toBe("needs_user");
    expect(route).toMatchObject({ agent: null, model: null, effort: null, minutes: null });
    expect(route.reason).toBe(
      "any ticket → claude-code/default (rule default); claude-code is switched off in settings" +
        " → fallback codex/default; codex has no adapter yet → no agent available",
    );
  });
});

const TYPES = "feature bugfix refactor chore test docs research migration".split(" ");
const LEVELS = [...EFFORTS, null];
/** Every ticket small enough to route, by its labels, with no label among each one's values. */
const MIXES: Labels[] = [...TYPES, null].flatMap((type) =>
  LEVELS.flatMap((risk) =>
    ["S", "M"].flatMap((size) => LEVELS.map((level) => labels(type, risk, size, level))),
  ),
);

describe("the repo's own routing: Claude does every ticket for now", () => {
  const ON = { codex: true, devin: true };
  const ALL = ["claude-code", "codex", "devin"];
  const routing = async (choices: Record<string, boolean>, adapters?: string[]) => {
    const unavailable = unavailableAgents(await readRegistry(REGISTRY), choices, adapters);
    return { ...(await input()), unavailable };
  };

  it.each([
    ["with an adapter for every agent", {}, ALL],
    ["with every agent switched on and an adapter for each", ON, ALL],
  ])(
    "sends every mix of type, risk, size and complexity to Claude Code, %s",
    async (_, choices, adapters) => {
      const now = await routing(choices, adapters);
      expect(MIXES).toHaveLength(9 * 4 * 2 * 4);
      for (const ticket of MIXES) {
        for (const retry of [false, true]) {
          const { state, route } = decideRoute(ticket, now, retry);
          const at = JSON.stringify({ ...ticket, retry });
          expect(state, at).toBe("awaiting_approval");
          expect(route, at).toMatchObject({ agent: "claude-code", model: OPUS });
        }
      }
    },
  );

  it("says why in one line, for every mix as the engine routes it today, naming no agent that is off", async () => {
    const now = await routing({});
    expect(decideRoute(labels("docs", "low", "S", "low"), now).route.reason).toBe(
      "any ticket → claude-code/default (rule default); effort low (complexity low); budget 45 min, $10",
    );
    for (const ticket of MIXES) {
      expect(decideRoute(ticket, now).route.reason).toMatch(
        /^any ticket → claude-code\/(?!.*codex).*$/,
      );
    }
  });

  it("has only rules that some ticket matches and whose own agent takes it", async () => {
    const now = await routing({});
    const used = MIXES.map(
      (ticket) =>
        /\(rule ([\w-]+)\)(?!.*fallback)/.exec(decideRoute(ticket, now).route.reason)?.[1],
    );
    expect(new Set(used)).toEqual(new Set(now.table.rules.map(({ name }) => name)));
  });

  it("asks the user when Claude Code is switched off, whatever else is on", async () => {
    const { state, route } = decideRoute(
      labels("docs", "low", "S"),
      await routing({ ...ON, "claude-code": false }),
    );
    expect(state).toBe("needs_user");
    expect(route.reason).toContain("codex has no adapter yet → no agent available");
  });
});

describe("a rule that matches on complexity", () => {
  const rule = (name: string, match: string, agent: string, fallback: string) =>
    `  - name: ${name}\n    match: ${match}\n    agent: ${agent}\n    model: default\n    fallback: {agent: ${fallback}, model: default}\n`;
  const agent = (name: string) =>
    `  ${name}:\n    models:\n      default: ${name}-1\n    strengths: [docs]\n`;
  const text =
    `agents:\n${agent("a")}${agent("b")}budgets:\n  S: {minutes: 1, usd: 2}\nrouting:\n` +
    rule("hard", "{complexity: high}", "a", "b") +
    rule("usual", "{type: docs, complexity: [medium]}", "b", "a") +
    rule("rest", "{}", "a", "b");
  const routed = (type: string, complexity: string | null) => {
    const ticket = labels(type, "low", "S", complexity);
    const now = { table: parseRoutingTable(text), unavailable: new Map<string, string>() };
    const { route } = decideRoute(ticket, now);
    return [route.reason, explainRoute({ ...ticket, route: { ...route, routed_at: "" } }, now)];
  };

  it.each([
    ["high", "docs", "high", "complexity high → a/default (rule hard)", "A high-complexity ticket"],
    [
      "one of a list",
      "docs",
      "medium",
      "type docs, complexity medium → b",
      "A medium-complexity docs",
    ],
    [
      "none, as medium",
      "docs",
      null,
      "type docs, complexity medium → b",
      "A medium-complexity docs",
    ],
    [
      "none it names",
      "docs",
      "low",
      "any ticket → a/default (rule rest)",
      "A docs ticket no earlier",
    ],
  ])("matches %s", (_name, type, complexity, reason, why) => {
    const [said, explained] = routed(type, complexity);
    expect(said?.slice(0, reason.length)).toBe(reason);
    expect(explained?.slice(0, why.length)).toBe(why);
  });
});

describe("effort", () => {
  it.each([
    ["low", false, "low", "low (complexity low)"],
    ["medium", false, "medium", "medium (complexity medium)"],
    ["high", false, "high", "high (complexity high)"],
    [null, false, "medium", "medium (no complexity set)"],
    ["huge", false, "medium", "medium (no complexity set)"],
    ["low", true, "medium", "medium (retry, one step up from low)"],
    ["medium", true, "high", "high (retry, one step up from medium)"],
    ["high", true, "high", "high (retry, already high)"],
    [null, true, "high", "high (retry, one step up from medium)"],
  ])("for complexity %s, retry %s, is %s", async (complexity, retry, effort, why) => {
    const { route } = decideRoute(labels("docs", "low", "S", complexity), await input(), retry);
    expect(route.effort).toBe(effort);
    expect(route.reason).toContain(`; effort ${why}; `);
  });

  it.each([
    // [complexity, the last run's effort, one step harder?, effort, why]
    ["low", "high", true, "high", "high (retry, already high)"],
    ["low", "medium", true, "high", "high (retry, one step up from medium)"],
    ["high", "low", true, "high", "high (retry, already high)"],
    ["medium", "low", true, "high", "high (retry, one step up from medium)"],
    ["low", "high", false, "high", "high (as hard as its last run)"],
    ["high", "low", false, "high", "high (complexity high)"],
  ] as const)(
    "never drops below the last run's: complexity %s after %s, harder %s, is %s",
    async (complexity, last, harder, effort, why) => {
      const ticket = labels("docs", "low", "S", complexity);
      const { route } = decideRoute(ticket, await input(), harder, last);
      expect(route.effort).toBe(effort);
      expect(route.reason).toContain(`; effort ${why}; `);
    },
  );

  it("comes from complexity and retry alone, whatever the type, risk and size (property)", async () => {
    const now = await input();
    const first: Record<string, Effort> = { low: "low", medium: "medium", high: "high" };
    const again: Record<string, Effort> = { low: "medium", medium: "high", high: "high" };
    for (const ticket of MIXES) {
      const complexity = ticket.complexity ?? "medium";
      const at = JSON.stringify(ticket);
      expect(decideRoute(ticket, now).route.effort, at).toBe(first[complexity]);
      expect(decideRoute(ticket, now, true).route.effort, at).toBe(again[complexity]);
    }
  });
});

describe("too big", () => {
  it.each([
    ["L", "size L: too big: split it"],
    ["XL", "size XL: too big: split it"],
    [null, "no size: too big: split it"],
    ["constructor", "size constructor: too big: split it"],
    ["toString", "size toString: too big: split it"],
  ])("sends size %s to the user", async (size, reason) => {
    const { state, route } = decideRoute(labels("feature", "low", size), await input());
    expect(state).toBe("needs_user");
    expect(route).toMatchObject({ agent: null, reason });
  });
});

describe("repo", () => {
  it("reads the top-level repo: owner/name", () => {
    expect(parseRepo("version: 1\nrepo: owner/name.js   # the project\nagents:\n")).toBe(
      "owner/name.js",
    );
  });

  it.each([
    ["no repo line", "version: 1\n"],
    ["an owner alone", "repo: owner\n"],
    ["a quoted value", 'repo: "owner/name"\n'],
    ["a repo line nested under another key", "agents:\n  repo: owner/name\n"],
  ])("refuses %s, saying what it needs", (_name, text) => {
    expect(() => parseRepo(text)).toThrow("needs a `repo: owner/name` line");
  });
});

describe("routing table", () => {
  const text = (rules: string) =>
    `agents:\n  a:\n    enabled: true\n    models:\n      default: m1\nbudgets:\n  S: {minutes: 1, usd: 2}\nrouting:\n${rules}`;
  const rule = "  - name: r\n    match: {}\n    agent: a\n    model: default\n";

  it("reads rules, models and budgets", () => {
    const table = parseRoutingTable(
      text(`${rule}    fallback: {agent: a, model: default}   # note\n`),
    );
    expect(table.rules).toEqual([
      {
        name: "r",
        match: {},
        agent: "a",
        model: "default",
        fallback: { agent: "a", model: "default" },
      },
    ]);
    expect(table.models).toEqual({ a: { default: "m1" } });
    expect(table.budgets).toEqual({ S: { minutes: 1, usd: 2 } });
  });

  it("rejects a rule matching on a label other than type, risk or size", () => {
    const odd = "  - name: r\n    match: {colour: red}\n    agent: a\n    model: default\n";
    expect(() =>
      parseRoutingTable(text(`${odd}    fallback: {agent: a, model: default}\n`)),
    ).toThrow(/rule "r" can match only type, risk, size/);
  });

  it.each(["hgih", "[low, hgih]", "[]"])("rejects a rule matching on complexity %s", (level) => {
    const odd = `  - name: r\n    match: {complexity: ${level}}\n    agent: a\n    model: default\n`;
    expect(() =>
      parseRoutingTable(text(`${odd}    fallback: {agent: a, model: default}\n`)),
    ).toThrow(/rule "r" can match complexity only on low, medium, high/);
  });

  it.each([
    ["zero minutes", "{minutes: 0, usd: 2}"],
    ["no usd", "{minutes: 1}"],
    ["a word for a number", "{minutes: many, usd: 2}"],
  ])("rejects a budget with %s", (_name, budget) => {
    const bad = text(`${rule}    fallback: {agent: a, model: default}\n`).replace(
      "{minutes: 1, usd: 2}",
      budget,
    );
    expect(() => parseRoutingTable(bad)).toThrow(/budget S needs \{minutes: <n>, usd: <n>\}/);
  });

  it("rejects a rule without a fallback, or naming an unknown agent or model", () => {
    expect(() => parseRoutingTable(text(rule))).toThrow(/rule "r".*fallback/);
    const bad = `${rule}    fallback: {agent: b, model: default}\n`;
    expect(() => parseRoutingTable(text(bad))).toThrow(/rule "r".*agent "b"/);
    const inherited = `${rule}    fallback: {agent: constructor, model: name}\n`;
    expect(() => parseRoutingTable(text(inherited))).toThrow(/rule "r".*agent "constructor"/);
    const inheritedModel = `${rule}    fallback: {agent: a, model: toString}\n`;
    expect(() => parseRoutingTable(text(inheritedModel))).toThrow(/rule "r".*model "toString"/);
    const model = `${rule}    fallback: {agent: a, model: cheap}\n`;
    expect(() => parseRoutingTable(text(model))).toThrow(/rule "r".*model "cheap"/);
  });
});

describe("routing the store", () => {
  let file: string;
  let store: TicketStore;
  beforeEach(async () => {
    file = join(await mkdtemp(join(tmpdir(), "istack-test-")), "conductor.db");
    store = openStore(file);
  });
  afterEach(() => store.close());

  it("routes new open tickets of the repo, stores the route and moves the state", async () => {
    store.upsert(facts(1), T0);
    store.upsert(facts(2, { size: "L" }), T0);
    store.upsert(facts(3, { github: "closed" }), T0);
    store.upsert(facts(4, { repo: "other/repo" }), T0);
    const result = routeTickets(store, R, await input(), T1);
    expect(result).toMatchObject({ repo: R, routed: [1], needs_user: [2], withdrawn: [] });
    const byNumber = (n: number, repo = R) =>
      result.tickets.find((t) => t.number === n && t.repo === repo);
    expect(byNumber(1)).toMatchObject({
      state: "awaiting_approval",
      updated_at: T1.toISOString(),
      route: { agent: "claude-code", model: OPUS, effort: "medium", minutes: 120, usd: 25 },
    });
    expect(byNumber(1)?.route?.routed_at).toBe(T1.toISOString());
    expect(byNumber(2)).toMatchObject({ state: "needs_user", route: { agent: null } });
    expect(byNumber(3)).toMatchObject({ state: "new", route: null });
    expect(byNumber(4, "other/repo")).toMatchObject({ state: "new", route: null });
  });

  it("routes a ticket once: routing again changes nothing", async () => {
    store.upsert(facts(1), T0);
    const first = routeTickets(store, R, await input(), T1);
    const again = routeTickets(store, R, await input(), new Date("2026-12-18T00:00:00Z"));
    expect(again).toEqual({ ...first, routed: [], needs_user: [] });
  });

  it("keeps stored routes across closing and reopening the store", async () => {
    store.upsert(facts(1), T0);
    const before = routeTickets(store, R, await input(), T1).tickets;
    expect(before[0]?.route).toMatchObject({ agent: "claude-code", reason: expect.any(String) });
    store.close();
    store = openStore(file);
    expect(store.routedTickets()).toEqual(before);
  });

  it("withdraws an awaiting ticket whose issue closed, lost its label or is gone", async () => {
    for (const n of [1, 2, 3, 4]) store.upsert(facts(n), T0);
    routeTickets(store, R, await input(), T0);
    store.upsert(facts(1, { github: "closed" }), T1);
    store.upsert(facts(2, { github: "unlabelled" }), T1);
    store.upsert(facts(3, { github: "gone" }), T1);
    const result = routeTickets(store, R, await input(), T1);
    expect(result.withdrawn).toEqual([1, 2, 3]);
    for (const n of [1, 2, 3]) {
      expect(result.tickets[n - 1]).toMatchObject({ state: "new", route: null });
    }
    expect(result.tickets[3]).toMatchObject({ state: "awaiting_approval" });
    // Relabelled, it is routed again.
    store.upsert(facts(2), T1);
    expect(routeTickets(store, R, await input(), T1).routed).toEqual([2]);
  });

  it("requeues a needs_user ticket as new, dropping its route, and refuses any other", async () => {
    store.upsert(facts(1, { size: "L" }), T0);
    store.upsert(facts(2), T0);
    routeTickets(store, R, await input(), T0);
    expect(requeue(store, R, 1, T1)).toMatchObject({ state: "new", route: null });
    expect(store.routedTickets()[0]).toMatchObject({ state: "new", route: null });
    expect(() => requeue(store, R, 2, T1)).toThrow(
      "is awaiting_approval; only a needs_user ticket",
    );
    expect(store.routedTickets()[1]).toMatchObject({ state: "awaiting_approval" });
    expect(() => requeue(store, R, 9, T1)).toThrow(`no ticket ${R}#9`);
  });
});

describe("a ticket that needs the Mac", () => {
  /** What routing says of an issue with this body, synced from GitHub. */
  async function need(body: string) {
    const store = openStore(":memory:");
    try {
      const filed: RunIssue = { ...issue(4, ["status:triage", "size:S"]), body };
      const gh = fakeGh(() => world(filed));
      await syncTickets(store, gh, R, T0);
      return macNeed(store, { repo: R, number: 4 });
    } finally {
      store.close();
    }
  }

  it.each([
    ["with what for", "### Waits for\nneeds the Mac: Xcode\n\n### Risk\nlow", "Xcode"],
    [
      "in a list, after another ticket",
      "### Waits for\n- #12\n- **Needs the Mac**: Xcode.\n",
      "Xcode",
    ],
    [
      "on one line with other tickets",
      "### Waits for\n#12, #13 and needs the Mac: Xcode; #14",
      "Xcode",
    ],
    ["as a sentence", "### Waits for\n#12. Needs the Mac: Xcode.", "Xcode"],
    [
      "as a sentence before another",
      "### Waits for\nNeeds the Mac: Xcode 26.1. Then #12.",
      "Xcode 26.1",
    ],
    ["in a checklist", "### Waits for\n- [ ] needs the Mac: Xcode", "Xcode"],
    ["in a numbered list", "### Waits for\n1. needs the Mac: Xcode", "Xcode"],
    ["in brackets", "### Waits for\n#12 (needs the Mac: Xcode)", "Xcode"],
    ["with it as its subject", "### Waits for\nIt needs the Mac: Xcode", "Xcode"],
    [
      "with a detail in brackets",
      "### Waits for\nneeds the Mac: a phone (iOS 26)",
      "a phone (iOS 26)",
    ],
    ["after something it isn't", "### Waits for\nnot blocked, but needs the Mac: Xcode", "Xcode"],
    [
      "on a later line than a no",
      "### Waits for\n#12 no longer needs the Mac\nneeds the Mac: Xcode",
      "Xcode",
    ],
    ["without what for", "### Waits for\n#12, needs the Mac\n", null],
    [
      "where today's form puts it",
      "### Depends on\nneeds the Mac: Xcode, a simulator",
      "Xcode, a simulator",
    ],
  ])("says so on what it waits for, %s", async (_name, body, why) => {
    expect(await need(body)).toEqual({ why });
  });

  it.each([
    ["waits for nothing", "### Waits for\nnothing\n"],
    ["waits for tickets", "### Waits for\n#12, #13\n"],
    ["says it elsewhere", "### Goal\nneeds the Mac: Xcode\n\n### Waits for\nnothing\n"],
    ["says it no longer does", "### Waits for\n#12, which no longer needs the Mac\n"],
    ["answers no", "### Waits for\nneeds the Mac: no\n"],
    ["answers none", "### Waits for\n- **Needs the Mac:** None.\n"],
    ["says nothing in it does", "### Waits for\nnothing here needs the Mac\n"],
    ["says it in a hint", "### Waits for\n<!-- needs the Mac: Xcode -->\nnothing\n"],
    ["says nothing", ""],
  ])("can run anywhere when it %s", async (_name, body) => {
    expect(await need(body)).toBeNull();
  });

  it("can run anywhere, as far as is known, before its body was synced", () => {
    const store = openStore(":memory:");
    store.upsert(facts(1), T0);
    expect(macNeed(store, { repo: R, number: 1 })).toBeNull();
    store.close();
  });
});

describe("store migration", () => {
  it("upgrades a v1 store: keeps its tickets and adds routes", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "istack-test-")), "conductor.db");
    const v1 = new DatabaseSync(file);
    v1.exec(MIGRATIONS[0] as string);
    v1.exec(`INSERT INTO tickets VALUES ('${R}', 1, 'Old', 'feature', 'medium', 'M', 'new',
      'open', '2026-12-01T00:00:00Z', '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z')`);
    v1.exec("PRAGMA user_version = 1");
    v1.close();
    const store = openStore(file);
    try {
      expect(store.ticket(R, 1)).toMatchObject({ title: "Old", state: "new" });
      const result = routeTickets(store, R, await input(), T1);
      expect(result.tickets[0]).toMatchObject({ state: "awaiting_approval", route: { usd: 25 } });
    } finally {
      store.close();
    }
    const check = new DatabaseSync(file);
    const { user_version } = check.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    check.close();
    expect(user_version).toBe(MIGRATIONS.length);
    expect(MIGRATIONS.length).toBe(8);
  });
});

describe("gh", () => {
  it("passes -R owner/repo on every call sync makes", async () => {
    const calls: string[][] = [];
    const store = openStore(":memory:");
    try {
      store.upsert(facts(5), T0);
      await syncTickets(
        store,
        fakeGh(() => world(issue(4, ["status:triage"])), calls),
        R,
        T0,
      );
    } finally {
      store.close();
    }
    expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual(["issue list", "issue view"]);
    for (const args of calls) expect(args.slice(-2), args.join(" ")).toEqual(["-R", R]);
  });

  it("reads a ticket's complexity from its complexity: label, null without one", async () => {
    const store = openStore(":memory:");
    try {
      const both = world(
        issue(4, ["status:triage", "complexity:low"]),
        issue(5, ["status:triage"]),
      );
      const { tickets } = await syncTickets(
        store,
        fakeGh(() => both),
        R,
        T0,
      );
      expect(tickets.map((t) => t.complexity)).toEqual(["low", null]);
    } finally {
      store.close();
    }
  });

  it("finds gh in Homebrew's folders when launched from Finder, with the system PATH", () => {
    expect(ghPath("/usr/bin:/bin:/usr/sbin:/sbin")).toBe(
      "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
    );
    expect(ghPath("/opt/homebrew/bin:/usr/bin")).toBe("/opt/homebrew/bin:/usr/bin:/usr/local/bin");
    expect(ghPath(undefined)).toBe("/opt/homebrew/bin:/usr/local/bin");
  });
});
