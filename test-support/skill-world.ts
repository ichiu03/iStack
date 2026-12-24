// A repo with an app of one button and a copy of the skill that proves changes in the app, one of whose
// steps clicks it: for the tests of a skill's edit (engine/src/conductor/skill-edit.ts).
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROVING_SKILL } from "../engine/src/work-skills.ts";
import { commitFiles, gitIn } from "./run-clone.ts";

export const SKILL_PAGE = `${PROVING_SKILL}/features/tea.md`;
/** The step that names the button. */
export const TEA = '# Tea\n\n- `click "Make tea"`, then `see cup`: there is tea.\n';
/** A line of the skill's first page. */
export const FIRST = "Open the app.";

/** Puts them on the default branch, from `checkout`. */
export async function seedSkill(checkout: string): Promise<void> {
  await mkdir(dirname(join(checkout, SKILL_PAGE)), { recursive: true });
  await symlink("features/tea.md", join(checkout, PROVING_SKILL, "linked.md"));
  await commitFiles(checkout, [
    ["app.html", "<button>Make tea</button>\n"],
    [`${PROVING_SKILL}/SKILL.md`, `# Prove it\n\n${FIRST}\n`],
    [`${PROVING_SKILL}/launch.ts`, "open();\n"],
    [SKILL_PAGE, TEA],
  ]);
  gitIn(checkout, "add", "-A");
  gitIn(checkout, "commit", "-qm", "A link");
  gitIn(checkout, "push", "-q", "origin", "main");
}

/** Shell that leaves `text` in a run's outbox as `name`. */
export const shell = (name: string, text: string) => `cat > "$box/${name}" <<'EOF'\n${text}\nEOF\n`;
