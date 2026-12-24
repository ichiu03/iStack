// A routing table with several agents and rules, for tests of how rules, fallbacks and reasons
// work. The repo's own has one rule while Claude does every ticket.
import { parseRoutingTable } from "../engine/src/registry.ts";

const REGISTRY = `
agents:
  claude-code:
    enabled: true
    models:
      default: claude-opus-5-5
      hard_design: claude-fable-5-2
    strengths: [feature, bugfix, refactor, test, docs, research]
  codex:
    enabled: true
    models:
      default: astra
      cheap: sol
    strengths: [bugfix, chore, migration, test, docs]
  devin:
    enabled: false
    models:
      default: devin
    strengths: [chore, bugfix]
budgets:
  S: {minutes: 45, usd: 10}
  M: {minutes: 120, usd: 25}
routing:
  - name: high-risk-to-strongest
    match: {risk: high}
    agent: claude-code
    model: default
    fallback: {agent: codex, model: default}
  - name: research-to-claude
    match: {type: research}
    agent: claude-code
    model: default
    fallback: {agent: codex, model: default}
  - name: small-mechanical-to-cheap
    match: {size: S, type: [chore, docs, test]}
    agent: codex
    model: cheap
    fallback: {agent: claude-code, model: default}
  - name: migration-to-codex
    match: {type: migration, risk: low}
    agent: codex
    model: default
    fallback: {agent: claude-code, model: default}
  - name: default
    match: {}
    agent: claude-code
    model: default
    fallback: {agent: codex, model: default}
`;

export const manyRules = () => parseRoutingTable(REGISTRY);
