// A repo with an app of one button and a copy of the skill that proves changes in the app, one of whose
// steps clicks it: for the tests of a skill's edit (engine/src/conductor/skill-edit.ts).
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROVING_SKILL } from "../engine/src/work-skills.ts";
import { commitFiles, gitIn } from "./run-clone.ts";

export const SKILL_PAGE = `${PROVING_SKILL}/features/tea.md`;
/** The step that names the button. */
export const TEA = '# Tea\n\n- `click "Make tea"`, then `see cup`: there is tea.\n';
/** A line of the skill's first page. */
export const FIRST = "Open the app.";

/** The skill's first page: what Claude Code reads as it loads the skill, a command it runs then, and words. */
export const SKILL_HEAD = `---
name: verify-istack
description: Proves a change
---
# Prove it

${FIRST}
Now: !\`date\`
Not run: KEY=!\`whoami\`

---
The end.
`;

/** Puts them on the default branch, from `checkout`. */
export async function seedSkill(checkout: string): Promise<void> {
  await mkdir(dirname(join(checkout, SKILL_PAGE)), { recursive: true });
  await symlink("features/tea.md", join(checkout, PROVING_SKILL, "linked.md"));
  const program = join(checkout, PROVING_SKILL, "program.md");
  await writeFile(program, "Run me.\n");
  await chmod(program, 0o755);
  await commitFiles(checkout, [
    ["app.html", "<button>Make tea</button>\n"],
    [`${PROVING_SKILL}/SKILL.md`, SKILL_HEAD],
    [`${PROVING_SKILL}/launch.ts`, "open();\n"],
    [SKILL_PAGE, TEA],
  ]);
  gitIn(checkout, "add", "-A");
  gitIn(checkout, "commit", "-qm", "A link and a program");
  gitIn(checkout, "push", "-q", "origin", "main");
}

/** Shell that leaves `text` in a run's outbox as `name`. */
export const shell = (name: string, text: string) => `cat > "$box/${name}" <<'EOF'\n${text}\nEOF\n`;
