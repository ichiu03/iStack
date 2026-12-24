// The approval reason in plain words (explainRoute): why this agent and model and not the others,
// by a table with several rules, and by the repo's own.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { manyRules } from "../../test-support/many-rules.ts";
import type { Ticket } from "../src/api.ts";
import { approvalQueue } from "../src/conductor/approval.ts";
import { decideRoute, explainRoute, type RoutingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";
import { readRoutingTable } from "../src/registry.ts";

const REGISTRY = resolve(import.meta.dirname, "../../.istack/agents.yaml");
const DEVIN_OFF = "devin is off in the registry";

type Labels = Pick<Ticket, "type" | "risk" | "size" | "complexity">;
const labels = (type: string, risk: string, size: string): Labels => ({
  type,
  risk,
  size,
  complexity: null,
});

async function input(unavailable: Record<string, string>): Promise<RoutingInput> {
  return { table: manyRules(), unavailable: new Map(Object.entries(unavailable)) };
}

/** The ticket routed as decideRoute routes it, then explained. */
function explained(ticket: Labels, routing: RoutingInput): string {
  const { route } = decideRoute(ticket, routing);
  return explainRoute({ ...ticket, route: { ...route, routed_at: "" } }, routing);
}

describe("explainRoute", () => {
  it("says why Claude has a ticket by the repo's own rule, and offers no agent that is off", async () => {
    const table = await readRoutingTable(REGISTRY);
    const off = { codex: "codex is off in the registry", devin: DEVIN_OFF };
    const routing = { ...(await input(off)), table };
    expect(explained(labels("migration", "high", "M"), routing)).toBe(
      "A migration ticket → claude-code/default (claude-opus-5-5), by rule default; migration is" +
        " one of claude-code's strengths. Not codex: codex is off in the registry." +
        " Not devin: devin is off in the registry.",
    );
  });

  it("names the rule, the agent's strength, the fallback and why not the others", async () => {
    const routing = await input({ devin: DEVIN_OFF });
    expect(explained(labels("docs", "low", "S"), routing)).toBe(
      "A small docs ticket → codex/cheap (sol), by rule small-mechanical-to-cheap; docs is one of" +
        " codex's strengths. claude-code/default (claude-opus-5-5) is the fallback, used only if" +
        " codex can't take work. Not devin: devin is off in the registry.",
    );
  });

  it("says the fallback took it, and why the rule's agent couldn't", async () => {
    const routing = await input({ codex: "codex has no adapter yet", devin: DEVIN_OFF });
    expect(explained(labels("migration", "low", "M"), routing)).toBe(
      "A low-risk migration ticket → claude-code/default (claude-opus-5-5), the fallback of rule" +
        " migration-to-codex: that rule prefers codex/default (astra), but codex has no adapter" +
        " yet. claude-code's strengths: feature, bugfix, refactor, test, docs, research." +
        " Not devin: devin is off in the registry.",
    );
  });

  it("says why for the catch-all rule and for a high-risk ticket", async () => {
    const routing = await input({ devin: DEVIN_OFF });
    expect(explained(labels("feature", "medium", "M"), routing)).toBe(
      "A feature ticket no earlier rule covers → claude-code/default (claude-opus-5-5), by rule" +
        " default; feature is one of claude-code's strengths. codex/default (astra) is the" +
        " fallback, used only if claude-code can't take work. Not devin: devin is off in the registry.",
    );
    expect(explained(labels("bugfix", "high", "S"), routing)).toMatch(
      /^A high-risk ticket → claude-code\/default \(claude-opus-5-5\), by rule high-risk-to-strongest;/,
    );
  });

  it("says when the user picked the agent, and what the rule would have", async () => {
    const routing = await input({ devin: DEVIN_OFF });
    const ticket = labels("docs", "low", "S");
    const route = {
      agent: "claude-code",
      model: "claude-fable-5-2",
      effort: "low" as const,
      minutes: 45,
      usd: 10,
      reason: "",
      routed_at: "",
    };
    expect(explainRoute({ ...ticket, route }, routing)).toBe(
      "You picked claude-code/hard_design (claude-fable-5-2); rule small-mechanical-to-cheap would" +
        " send a small docs ticket to codex/cheap (sol). docs is one of claude-code's strengths." +
        " Not devin: devin is off in the registry.",
    );
  });

  it("never says the user picked a route the rules made, whatever changed since", async () => {
    const docs = labels("docs", "low", "S");
    // Routed to codex, which was switched off afterwards.
    const routed = decideRoute(docs, await input({ devin: DEVIN_OFF })).route;
    const now = await input({ codex: "codex is switched off in settings", devin: DEVIN_OFF });
    expect(explainRoute({ ...docs, route: { ...routed, routed_at: "" } }, now)).toMatch(
      /^A small docs ticket → codex\/cheap \(sol\), by rule small-mechanical-to-cheap;/,
    );
    // Routed to the fallback while codex was off; codex is back on now.
    const off = await input({ codex: "codex has no adapter yet", devin: DEVIN_OFF });
    const fell = decideRoute(docs, off).route;
    expect(
      explainRoute(
        { ...docs, route: { ...fell, routed_at: "" } },
        await input({ devin: DEVIN_OFF }),
      ),
    ).toMatch(
      /the fallback of rule small-mechanical-to-cheap: that rule prefers codex\/cheap \(sol\), but codex couldn't take work when it was routed\./,
    );
  });

  it("says the user picked it when they reassigned it, even to the fallback", async () => {
    const docs = labels("docs", "low", "S");
    const off = await input({ codex: "codex has no adapter yet", devin: DEVIN_OFF });
    const { route } = decideRoute(docs, off);
    const reason = `${route.reason}; reassigned by the user to claude-code/default`;
    expect(explainRoute({ ...docs, route: { ...route, reason, routed_at: "" } }, off)).toMatch(
      /^You picked claude-code\/default \(claude-opus-5-5\); rule small-mechanical-to-cheap would send a small docs ticket to codex\/cheap \(sol\)\./,
    );
  });

  it("is what the approval queue shows each waiting ticket", async () => {
    const routing = await input({ codex: "codex has no adapter yet", devin: DEVIN_OFF });
    const store = openStore(":memory:");
    const now = new Date();
    const facts = { repo: "o/r", number: 7, title: "Docs", github: "open" as const, filed_at: "" };
    store.upsert({ ...facts, ...labels("docs", "low", "S") }, now);
    const { route, state } = decideRoute(labels("docs", "low", "S"), routing);
    store.setRoute("o/r", 7, { ...route, routed_at: now.toISOString() });
    store.setState("o/r", 7, state, now);
    const [waiting] = approvalQueue(store, "o/r", routing).awaiting_approval;
    expect(waiting?.why).toMatch(
      /^A small docs ticket → claude-code\/default \(claude-opus-5-5\), the fallback of rule small-mechanical-to-cheap: that rule prefers codex\/cheap \(sol\), but codex has no adapter yet\./,
    );
  });
});
