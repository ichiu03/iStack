// Alfred making one rough version or measurement: one run of claude in a scratch folder of its own, in
// the workers' sandbox but with no network at all, beside a copy of the repo it can only read.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { foldersOf } from "../alfred/alfred.ts";
import { clean, object, text } from "../alfred/answer.ts";
import type { payFrom } from "../alfred/by-itself.ts";
import type { FilingRun } from "../alfred/filing.ts";
import { inert, namesPath } from "../alfred/mistakes.ts";
import { orSay, Shown } from "../alfred/words.ts";
import type { RoleTerms } from "../api.ts";
import { toItsEnd } from "../conductor/claude-adapter.ts";
import {
  claudeTemp,
  DENIED,
  letIn,
  RUN_TEMP_DIRS,
  runEnv,
  sandboxFor,
  workerSettings,
} from "../conductor/claude-worker.ts";
import { removeAll } from "../conductor/delete.ts";
import { CLAUDE_TEMP } from "../conductor/isolation.ts";
import { findSecret } from "../conductor/secrets.ts";
import { ghPath } from "../gh.ts";
import { isResult, readClaudeResult, resultIn, runGroup, STREAMED } from "../review/claude.ts";
import { copyBranch, tipOf } from "../review/clone.ts";
import { meter } from "../review/meter.ts";
import { schemaErrors } from "../review/result.ts";
import { filesIn, type RoughFile } from "./kept.ts";
import { brief, PAGE, system, WORDS } from "./prompt.ts";
import type { Rough } from "./rows.ts";

const TOOLS = "Read,Glob,Grep,Write,Edit,Bash";
const SCHEMA = object({
  done: { type: "boolean" },
  says: text(WORDS.says),
  learned: text(WORDS.learned),
});

export interface MakeDeps {
  url: string;
  command?: string | undefined;
  engineFiles: string[];
  /** Folders its shell may not read but for its own places in them (kept-places.ts). */
  shut: string[];
  /** What he runs on (roles.ts). */
  terms: RoleTerms;
  paid: ReturnType<typeof payFrom>;
}

/** What came of it. */
export interface Made {
  says: string;
  learned: string;
  files: RoughFile[];
  page: boolean;
}

/** The workers' settings (workerSettings) with no host at all to reach. */
function settings(
  [desk, tmp, clone, temp]: [desk: string, tmp: string, clone: string, temp: string],
  { engineFiles, shut }: Pick<MakeDeps, "engineFiles" | "shut">,
): string {
  const made = sandboxFor(desk, tmp, engineFiles, [clone]);
  const { sandbox, ...rest } = JSON.parse(
    workerSettings(letIn(made, shut, [desk, tmp, clone, temp])),
  );
  return JSON.stringify({ ...rest, sandbox: { ...sandbox, network: { allowedDomains: [] } } });
}

/** `claude`'s arguments: a worker's kind of run, with nothing it could reach the network by. */
const argsFor = (
  { clone, session }: { clone: string; session: string },
  { model, effort }: RoleTerms,
  set: string,
  rules: string,
) => [
  ...["-p", ...STREAMED, "--restricted", "--tools", TOOLS],
  ...["--permission-mode", "dontAsk", "--permission-prompts", "none"],
  ...["--strict-mcp-config", "--disable-slash-commands", "--settings", set, "--add-dir", clone],
  ...["--json-schema", JSON.stringify(SCHEMA), "--append-system-prompt", rules],
  ...["--model", model, "--effort", effort],
  ...["--session-id", session, "--no-session-persistence"],
  ...["--allowedTools", "Edit(/**)", "Write(/**)", "Bash(node *)"],
  ...["--disallowedTools", ...DENIED, `Edit(/${clone}/**)`, `Write(/${clone}/**)`],
];

/** His answer as it is kept: `learned` is fit for a public ticket, or there is none of it. */
function read(answer: unknown, { kind }: Rough, folders: string[], files: RoughFile[]): Made {
  if (schemaErrors(SCHEMA, answer, "answer").length)
    throw new Shown("his answer couldn't be read.");
  const raw = answer as { done: boolean; says: string; learned: string };
  const says = clean(raw.says, WORDS.says, folders, true);
  const learned = inert(clean(raw.learned, WORDS.learned, folders)).trim();
  if (findSecret(`${says}\n${learned}`))
    throw new Shown("what he said of it holds what looks like a secret, so it isn't kept.");
  if (!raw.done) throw new Shown(says || "he couldn't settle it, and didn't say why.");
  if (!says || !learned) throw new Shown("he didn't say what it showed.");
  if (namesPath(learned))
    throw new Shown("what he wrote for the ticket names a place on this Mac.");
  const page = kind === "sketch" && files.some(([path]) => path === PAGE);
  if (kind === "sketch" && !page) throw new Shown("he made no page to look at.");
  return { says, learned, files, page };
}

export async function make(rough: Rough, deps: MakeDeps, run: FilingRun): Promise<Made> {
  const { dir, env, signal, started } = run;
  const place = { url: deps.url, dir, env: { ...env, PATH: ghPath(env.PATH) }, signal };
  const clone = await orSay(
    "the repo couldn't be read from GitHub. Is this Mac online, and gh signed in?",
    tipOf(place).then(({ branch }) => copyBranch({ ...place, branch })),
  );
  const [desk, tmp, session] = [join(dir, "desk"), join(dir, "tmp"), rough.work as string];
  for (const one of [desk, claudeTemp(session), ...RUN_TEMP_DIRS.map((name) => join(tmp, name))])
    await mkdir(one, { recursive: true, mode: 0o700 });
  await writeFile(join(tmp, "npmrc"), "", { mode: 0o600 });
  try {
    const rules = await system(rough.kind);
    const set = settings([desk, tmp, clone, claudeTemp(session)], deps);
    const whole = { signal, started, dirs: [dir, claudeTemp(session)] };
    const raw = await deps.paid(async (spent) => {
      const count = meter(spent);
      const line = (one: string) => {
        count(one);
        return isResult(one);
      };
      const out = await toItsEnd(whole, (how) =>
        runGroup({
          ...{
            command: deps.command ?? "claude",
            args: argsFor({ clone, session }, deps.terms, set, rules),
            line,
          },
          ...{ cwd: desk, env: runEnv(env, tmp, desk, session), stdin: brief(rough, clone) },
          ...how,
        }),
      );
      return readClaudeResult(resultIn(out), deps.terms.model);
    });
    const files = await filesIn(desk);
    if (!files) throw new Shown("what he made is too big to keep.");
    return read(raw, rough, foldersOf(dir, clone), files);
  } finally {
    await removeAll(claudeTemp(session), CLAUDE_TEMP);
  }
}
