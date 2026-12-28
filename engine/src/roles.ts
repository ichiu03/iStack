// Which model each role of iStack's runs on, and how hard it thinks. The usual, for all of them, is
// claude-code's `models.default` and `effort` in `.istack/agents.yaml`; what the user changes for one
// role is in their settings file (`role.<role>.model`, `role.<role>.effort`). Asked as each run starts,
// so a change holds from the next one. No role keeps a model or an effort of its own in code.
import { dirname, join } from "node:path";
import {
  modelName,
  ROLES,
  type Role,
  type RoleSetting,
  type RolesSetting,
  type RoleTerms,
} from "./api.ts";
import { loadPrices } from "./ledger/prices.ts";
import { readAgentTerms } from "./registry.ts";
import { readRole } from "./settings.ts";

/** The agent every role is. */
export const CLAUDE = "claude-code";

export interface RoleFiles {
  registryFile: string;
  settingsFile: string;
}

/** What every role runs on unless the user changed it. */
export const usualTerms = (registryFile: string): Promise<RoleTerms> =>
  readAgentTerms(registryFile, CLAUDE);

/** The Claude models with a price beside the registry, which are all a role may run on: none when it can't be read. */
const pricedModels = (registryFile: string): Promise<string[]> =>
  loadPrices(join(dirname(registryFile), "prices.yaml")).then(
    ({ models }) => Object.keys(models).filter((id) => id.startsWith("claude-")),
    () => [],
  );

/** What the user has `role` run on instead of the usual, but for a model that has no price. */
export async function changedTerms(
  role: Role,
  { registryFile, settingsFile }: RoleFiles,
): Promise<Partial<RoleTerms>> {
  const { model, ...effort } = await readRole(settingsFile, role);
  const priced = model !== undefined && (await pricedModels(registryFile)).includes(model);
  return { ...(priced && { model }), ...effort };
}

/** What `role`'s next run runs on. */
export const roleTerms = async (role: Role, files: RoleFiles): Promise<RoleTerms> => ({
  ...(await usualTerms(files.registryFile)),
  ...(await changedTerms(role, files)),
});

const isUsual = (terms: RoleTerms, usual: RoleTerms) =>
  terms.model === usual.model && terms.effort === usual.effort;

const inWords = ({ model, effort }: RoleTerms) => `${modelName(model)}, ${effort} effort`;

/** "not the usual Opus 5.6, medium effort", for a run on anything else; undefined for one on that. */
export const notUsual = (terms: RoleTerms, usual: RoleTerms | undefined): string | undefined =>
  !usual || isUsual(terms, usual) ? undefined : `not the usual ${inWords(usual)}`;

/** Every role with what its next run runs on, and what each may be changed to. */
export async function rolesSetting(files: RoleFiles): Promise<RolesSetting> {
  const usual = await usualTerms(files.registryFile);
  const roles: RoleSetting[] = [];
  for (const role of ROLES) {
    const terms = await roleTerms(role, files);
    const said = notUsual(terms, usual);
    roles.push({ role, ...terms, ...(said && { not_usual: said }) });
  }
  const models = (await pricedModels(files.registryFile)).map((id) => ({
    id,
    name: modelName(id),
  }));
  return { usual, roles, models };
}
