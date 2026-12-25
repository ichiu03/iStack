// What a finished change's own files say of its risk, and whether it can be undone
// (engine/src/conductor/risk.ts): both only ever raise, and what can't be read counts as high.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ChangedFile,
  cantBeUndone,
  changeRisk,
  parseRiskRules,
  RISK_FILE,
} from "../src/conductor/risk.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";
import { BUILDER_RULES } from "../src/work-skills.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const RULES = `version: 1
levels:
  high:
    areas: [auth, secrets]
    paths:
      - ".github/workflows/**"   # CI judges every change
      - 'infra/*'
      - "**/secrets.ts"
  medium:
    areas:
      - other
    paths: ["AGENTS.md", docs/v?.md]
  low:
    areas: [docs]
    paths: []
review_tier: {low: light, medium: standard, high: strong}
`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-risk-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const changed = (...paths: string[]): ChangedFile[] =>
  paths.map((filename) => ({ filename, status: "modified" }));

async function rulesFile(text = RULES) {
  const file = join(dir, "risk.yaml");
  await writeFile(file, text);
  return file;
}
const risk = async (label: string | null, files: ChangedFile[], text = RULES) =>
  changeRisk(label, files, await rulesFile(text));

describe("a change's risk", () => {
  it("is raised by a path the rules rate higher than its ticket, and says which", async () => {
    expect(await risk("low", changed("a.ts", ".github/workflows/ci.yml"))).toEqual({
      level: "high",
      raised: "it changes .github/workflows/ci.yml, which is high risk though its ticket says low",
    });
    expect(await risk("low", changed("AGENTS.md"))).toMatchObject({ level: "medium" });
    expect(await risk("medium", changed("AGENTS.md"))).toEqual({ level: "medium", raised: null });
    expect(await risk(null, changed("infra/a.tf"))).toMatchObject({ level: "high" });
  });

  it("is never lower than the ticket says, whatever it changes", async () => {
    const order = ["low", "medium", "high"];
    for (const label of order) {
      for (const path of ["a.ts", "AGENTS.md", "infra/a.tf"]) {
        const { level } = await risk(label, changed(path));
        expect(order.indexOf(level ?? "")).toBeGreaterThanOrEqual(order.indexOf(label));
      }
    }
    // No label rates nothing, so a file that is only medium doesn't stand in for one.
    expect(await risk(null, changed("AGENTS.md"))).toEqual({ level: null, raised: null });
    expect(await risk("lowish", changed("a.ts"))).toEqual({ level: null, raised: null });
  });

  it("counts a file by the name it had too, and wherever its folder is", async () => {
    const moved = { filename: "a.yml", previous_filename: ".github/workflows/a.yml" };
    for (const files of [
      [{ ...moved, status: "renamed" }],
      changed("infra/deep/down.tf"),
      changed("secrets.ts"),
      changed("engine/src/secrets.ts"),
    ]) {
      expect(await risk("low", files)).toMatchObject({ level: "high" });
    }
    for (const path of [
      "docs/infra/a.md",
      "engine/mysecrets.ts",
      "githubXworkflows/a",
      "docs/v12.md",
    ])
      expect(await risk("low", changed(path))).toEqual({ level: "low", raised: null });
    expect(await risk("low", changed("docs/v1.md"))).toMatchObject({ level: "medium" });
  });

  it("is high when the rules can't be read, all of them", async () => {
    const why = /^the risk rules \(\.istack\/risk\.yaml\) can't be read, so it counts as high/;
    const high = { level: "high", raised: expect.stringMatching(why) };
    expect(await changeRisk("low", changed("a.md"), join(dir, "none.yaml"))).toEqual(high);
    const broken = [
      "",
      "levels:\n",
      RULES.replace("  high:", "  hihg:"),
      RULES.replace("  high:", "  high:\n    paths: []\n  highest:"),
      RULES.replace(/ {4}paths:\n( {6}- .*\n)+/, "    paths: []\n"), // high rates no path
      RULES.replace("  low:\n    areas: [docs]\n    paths: []\n", ""),
      RULES.replace("    paths:\n", "    pahts:\n"),
      RULES.replace('- "**/secrets.ts"', '- "**/{secrets,keys}.ts"'),
      RULES.replace("- 'infra/*'", "- infra/"),
      RULES.replace("- 'infra/*'", "- /infra/*"),
      RULES.replace("- 'infra/*'", "infra/*"),
      RULES.replace('paths: ["AGENTS.md", docs/v?.md]', "paths: AGENTS.md"),
    ];
    for (const text of broken) {
      expect(text).not.toBe(RULES);
      expect(await risk("low", changed("a.md"), text), text).toEqual(high);
    }
  });

  it("is high when it isn't known what the change is", async () => {
    const list = "GitHub doesn't list all the files it changes, so it counts as high risk";
    const many = Array.from({ length: 3000 }, (_, i) => `${i}.md`);
    for (const files of [[], changed(""), changed(...many)]) {
      const { level, raised } = await risk("low", files);
      expect([level, raised?.startsWith(list)]).toEqual(["high", true]);
    }
    const big = (filename: string) => [{ filename, status: "modified", changes: 9000 }];
    expect(await risk("low", big("a.sql"))).toMatchObject({
      level: "high",
      raised: expect.stringMatching(/^GitHub doesn't show what it changes in a\.sql/),
    });
    expect(await risk("low", big("a.md"))).toMatchObject({ level: "low" });
    // Only a part of it is there to read.
    const part = (changes: number) => [
      { filename: "a.ts", status: "modified", changes, patch: "@@ -1 +1 @@\n-a\n+b" },
    ];
    expect(await risk("low", part(3))).toMatchObject({
      level: "high",
      raised: expect.stringMatching(/^GitHub doesn't show what it changes in a\.ts/),
    });
    expect(await risk("low", part(2))).toMatchObject({ level: "low" });
  });

  it("is high when it brings a file GitHub shows nothing of, but a picture, a font or an empty one", async () => {
    const binary = (filename: string, status: string, sha = "a".repeat(40)) => [
      { filename, status, sha, changes: 0 },
    ];
    for (const status of ["added", "modified"]) {
      for (const path of ["bin/tool", "lib/a.node", "a.png.exe"]) {
        const raised = `GitHub doesn't show what it changes in ${path}, so it counts as high risk though its ticket says low`;
        expect(await risk("low", binary(path, status))).toEqual({ level: "high", raised });
      }
      for (const path of ["app/a.png", "b.JPG", "app/icon.icns", "fonts/a.woff2"])
        expect(await risk("low", binary(path, status)), path).toMatchObject({ level: "low" });
      const empty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
      expect(await risk("low", binary("a/.gitkeep", status, empty))).toMatchObject({
        level: "low",
      });
    }
    expect(await risk("low", binary("bin/tool", "removed"))).toMatchObject({ level: "low" });
    expect(await risk("low", binary("bin/tool", "renamed"))).toMatchObject({ level: "low" });
  });
});

describe("the project's own rules", () => {
  it("are read by the engine, from its own package, and rate every path they name", async () => {
    expect(RISK_FILE).toBe(join(ROOT, ".istack", "risk.yaml"));
    const text = await readFile(RISK_FILE, "utf8");
    const globs = [...text.matchAll(/^ {6}- "(.+?)"/gm)].map(([, glob]) => glob as string);
    const { high, medium, low } = parseRiskRules(text);
    expect(high.length + medium.length + low.length).toBe(globs.length);
    for (const glob of globs) {
      const path = glob.replace("**", "a/b.yml");
      expect(matchesGlob(path, glob)).toBe(true);
      expect([...high, ...medium, ...low].some((rule) => rule.test(path))).toBe(true);
    }
    expect(await changeRisk("low", changed(".istack/risk.yaml"))).toMatchObject({ level: "high" });
  });

  it("go into the packaged app", async () => {
    const { build } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
    expect(build.files).toContain(relative(ROOT, RISK_FILE));
  });
});

describe("a change that can't be undone", () => {
  let store: TicketStore;
  let pr = 0;
  beforeEach(() => {
    store = openStore(join(dir, "conductor.db"));
  });
  afterEach(() => store.close());

  const NOTHING = { tickets: [], body: null, files: [] };
  /** What is said of a PR nothing was said of before. */
  const judge = (change: Partial<Parameters<typeof cantBeUndone>[2]>) => {
    pr += 1;
    return cantBeUndone(store, { repo: "o/r", pr }, { ...NOTHING, ...change });
  };
  const adds = (line: string, filename = "scripts/a.sh") =>
    judge({ files: [{ filename, status: "modified", patch: `@@ -1 +1 @@\n-old\n+${line}` }] });

  it("is one its ticket or its PR marks one-way", () => {
    const marks = [
      "**Door:** one-way",
      "- **Door:** one-way (it drops the old table). **Blast radius:** high",
      "x\r\n\r\n### Door\r\n\r\none-way\r\n",
      "Door: `One way`",
      "**Door:** partly one-way",
      // PR #39's words, and #118's place for it: after others on its line.
      "Door: two-way for the code (revert), one-way only for the store version above. Blast radius: x",
      "Low by the rules. **Door:** one-way: it drops the old rows.",
      "One-way door: it deletes rows",
      "**Door:** irreversible",
      "1. **Door:** one-way",
      "| **Door** | one\u2011way |",
      "The door here can't be undone.",
      "**Door:** two-way for the code, and\none-way for the store.", // one line, wrapped
      "**Door**\npermanent",
      "**Door:** two-way, not one-way, but irreversible for the store",
      // Whatever doesn't plainly say two-way.
      "**Door:** unknown",
      "**Door:** two-way?",
      "**Door:** not two-way",
      "**Door:** permanent, no two-way about it",
      "Low. Door: permanent",
      "Door - permanent",
      "**Door:**",
      "### Door\n\n_No response_",
    ];
    for (const mark of marks) {
      expect(judge({ body: `## Risk and rollback\n${mark}\n` }), mark).toBe(
        "its pull request says so",
      );
      expect(judge({ tickets: ["", `### Goal\nx\n${mark}`] }), mark).toBe("its ticket says so");
    }
    const others = [
      "**Door:** two-way (cheap to walk back)",
      "**Door:** two-way, not one-way",
      "**Door:** **two-way**, not `one-way`. **Blast radius:** small",
      "High by the rules. **Door:** two-way: revert it. **Blast radius:** workers.",
      "### Door\n\nTwo way\n\nA one-way hash",
      "- **Door:** two-way\n- A one-way hash",
      "It requeues. Two-way door: revert the PR.", // PR #86's words
      "The indoor one-way street",
      "A one-way hash.\n\nAlfred is the front door: he aligns with the user",
      "",
    ];
    for (const other of others) expect(judge({ body: other, tickets: [other] }), other).toBeNull();
  });

  it("isn't one while the choice its PR was told to make is still unmade", () => {
    const told = [...BUILDER_RULES.matchAll(/\*\*Door:\*\* [\s\S]*?(?= \*\*Blast)/g)].map(String);
    expect(told.length).toBeGreaterThan(0);
    for (const text of [...told, "**Door:** two-way (cheap to walk back) or one-way"]) {
      expect(text).toMatch(/two-way .* or one-way/);
      expect(judge({ body: text }), text).toBeNull();
      expect(judge({ body: `${text} It is one-way.` }), text).not.toBeNull();
    }
  });

  it.each([
    ["deletes data", 'db.exec("DROP TABLE users")'],
    ["deletes data", "delete from users;"],
    ["deletes data", '  db.exec("DELETE FROM users");'],
    ["deletes data", "aws s3 rm s3://bucket --recursive"],
    ["deploys or publishes", "npx vercel deploy --prod"],
    ["deploys or publishes", "pnpm publish"],
    ["deploys or publishes", "terraform apply -auto-approve"],
    ["force-pushes", "git push origin main --force"],
    ["force-pushes", 'git(["push", "-f", "origin", "main"])'],
    ["messages other people", 'fetch("https://hooks.slack.com/services/x")'],
    ["messages other people", "await mailer.sendMail(message)"],
    ["deletes data", 'await queryInterface.dropTable("users");'],
    ["deletes data", "await prisma.user.deleteMany({});"],
    ["deletes data", "npx prisma migrate reset --force"],
    ["deletes data", "gh repo delete octo/app --yes"],
    ["deletes data", 'rm -rf "$HOME/Library/Application Support/App"'],
    ["deletes data", 'spawn("rm", ["-rf", "/var/lib/app"])'],
    ["deletes data", "git push origin --delete release"],
    ["deploys or publishes", 'execFile("npm", ["publish", "--access", "public"])'],
    ["deploys or publishes", "npm run deploy"],
    ["deploys or publishes", "cargo publish"],
    ["deploys or publishes", "gh workflow run release.yml"],
    ["force-pushes", "git push origin +main"],
    ["force-pushes", "git push -uf origin main"],
    ["messages other people", 'fetch("https://api.telegram.org/bot1/sendMessage")'],
    ["messages other people", "await octokit.rest.issues.createComment({ body })"],
    ["messages other people", 'gh pr review 7 --comment --body "done"'],
    ["deletes data", "DELETE FROM `users`;"],
    ["deletes data", "DELETE FROM users -- all"],
    ["deletes data", "TRUNCATE users;"],
    ["deletes data", 'await rm("/var/lib/app", { recursive: true });'],
    ["deletes data", "rm -rf -- /var/lib/app"],
    ["deletes data", "kubectl -n prod delete pod x"],
    ["deletes data", "git push -d origin release"],
    ["deletes data", "git push origin :release"],
    ["force-pushes", "git push origin +$BRANCH"],
    ["force-pushes", "git push -qf origin main"],
    ["deploys or publishes", "pnpm -r publish"],
    ["deploys or publishes", "pnpm --filter app publish"],
    ["deploys or publishes", "npm run publish"],
    ["deploys or publishes", "kubectl -n prod apply -f x.yaml"],
    ["deploys or publishes", "terraform -chdir=infra apply"],
    ["deploys or publishes", "docker compose push"],
    ["deploys or publishes", "electron-builder --publish always"],
    ["deploys or publishes", "      - uses: actions/deploy-pages@v4"],
    ["messages other people", "gh issue create --title x"],
    ["messages other people", "gh api repos/o/r/issues/1/comments -f body=x"],
    ["messages other people", "await resend.emails.send(mail)"],
    ["deletes data", 'DELETE FROM "public"."users";'],
    ["deletes data", 'DELETE FROM app."Users"'],
    ["deletes data", "DELETE FROM `app`.`users`;"],
    ["deletes data", "DELETE FROM [dbo].[Users];"],
    ["deletes data", "DELETE FROM ONLY users;"],
    ["deletes data", "DELETE FROM users RETURNING id;"],
    ["deletes data", 'await rm(join(homedir(), ".istack"), { recursive: true });'],
    [
      "deletes data",
      'rmSync(path.join(os.homedir(), ".istack"), { recursive: true, force: true });',
    ],
    ["deletes data", `await rm(\`\${homedir()}/.istack\`, { recursive: true });`],
    ["deletes data", 'await rm(join(process.env.HOME, ".istack"), { recursive: true });'],
    ["deletes data", 'await unlink(join(homedir(), ".istack", "conductor.db"));'],
    ["deletes data", 'await rm("/var/lib/app/data.db");'],
    ["deletes data", 'spawn("rm", ["-rf", join(homedir(), ".istack")])'],
    ["deletes data", "rm -rf dist ~/.istack"],
    ["deletes data", "rm --recursive --force ~/.istack"],
    ["deletes data", "rm -f ~/.istack/conductor.db"],
    ["deletes data", `rm -f "$lock" "\${HOME}/.istack/ledger.jsonl"`],
    ["deletes data", "TRUNCATE users CASCADE"],
    ["deletes data", "TRUNCATE users, orders;"],
    ["deletes data", 'TRUNCATE ONLY "public"."users" RESTART IDENTITY'],
    ["deletes data", "truncate users;"],
    ["deletes data", 'db.query("truncate users, orders");'],
    ["deletes data", "await sql`truncate users`;"],
    ["deletes data", "truncate users restart identity cascade"],
    ["deletes data", "ALTER TABLE users DROP email;"],
    ["deletes data", 'alter table "app"."users" drop if exists "email"'],
    ["deletes data", "ALTER TABLE users ADD a int, DROP email;"],
    ["deletes data", 'await knex.schema.dropTableIfExists("users");'],
    ["deletes data", 'await knex.schema.dropColumns("a", "b");'],
    ["deletes data", `await gh(["api", "-X", "DELETE", \`repos/\${repo}\`]);`],
    ["messages other people", 'await gh(["pr", "comment", String(pr), "--body", said]);'],
    ["messages other people", 'await gh(["issue", "create", "--title", title]);'],
    [
      "messages other people",
      `await gh(["api", \`repos/\${repo}/issues/\${pr}/comments\`, "-f", \`body=\${body}\`]);`,
    ],
    [
      "messages other people",
      `await gh(["api", "--method", "POST", path, "-f", \`body=\${body}\`]);`,
    ],
    ["messages other people", 'await forRepo(gh, repo)(["pr", "review", "7", "--approve"]);'],
    [
      "messages other people",
      'await forRepo(this.deps.gh, repo)(["issue", "comment", "7", "--body", said]);',
    ],
    ["messages other people", 'const args = ["pr", "comment", String(pr)];'],
    ["messages other people", "gh api -X POST repos/o/r/issues --input issue.json"],
    ["deletes data", 'db.exec("DELETE FROM \\"public\\".\\"users\\"")'],
    ["deletes data", `db.exec(\`DELETE FROM \${table}\`)`],
    ["deletes data", "DELETE FROM `my-app`.`users`;"],
    ["deletes data", 'await rm(join(home, ".istack"), { recursive: true });'],
    ["deletes data", 'await rm(process.env["HOME"] + "/.istack");'],
    ["deletes data", 'shutil.rmtree(os.path.expanduser("~/.istack"))'],
    ["deletes data", "find ~/.istack -name '*.jsonl' -delete"],
    [
      "deploys or publishes",
      `await gh(["api", \`repos/\${repo}/releases\`, "-f", "tag_name=v1"]);`,
    ],
    ["deploys or publishes", 'await gh(["release", "create", tag]);'],
    ["deploys or publishes", 'await forRepo(gh, repo)(["workflow", "run", "release.yml"]);'],
  ])("is one whose new lines do it: %s, %s", (act, line) => {
    expect(adds(line)).toBe(`scripts/a.sh ${act}`);
    // Not when the line goes, or stands in prose or a test.
    const patch = `@@ -1 +1 @@\n-${line}\n+old`;
    expect(judge({ files: [{ filename: "a.sh", status: "modified", patch }] })).toBeNull();
    for (const path of ["docs/a.md", "engine/test/a.test.ts", "e2e/a.ts"])
      expect(adds(line, path)).toBeNull();
  });

  /** The change with this patch. */
  const patched = (...lines: string[]) =>
    judge({
      files: [
        { filename: "a.ts", status: "modified", patch: ["@@ -1 +1 @@", ...lines].join("\n") },
      ],
    });

  it.each([
    ["deletes data", ["+db.exec(`DELETE FROM", "+  users`)"]],
    ["deletes data", [" db.exec(`DELETE FROM users", "-  WHERE id = 1", " `)"]],
    ["deletes data", ["+DROP", "+  TABLE users;"]],
    ["force-pushes", ['+execFile("git", [', '+  "push",', '+  "--force",', "+])"]],
    ["force-pushes", [" git push \\", "+  --force \\", "   origin main"]],
    ["deploys or publishes", ['+spawn("npm", [', '+  "publish",', "+])"]],
    ["deletes data", ['+await rm(join(homedir(), ".istack"), {', "+  recursive: true,", "+});"]],
    [
      "deletes data",
      ["+await rm(", '+  join(homedir(), ".istack"),', "+  { recursive: true },", "+);"],
    ],
    ["deletes data", ["+ALTER TABLE users", "+  DROP email;"]],
    [
      "messages other people",
      ["+await gh([", '+  "pr",', '+  "comment",', "+  String(pr),", "+]);"],
    ],
    ["deletes data", ["+DELETE FROM", '+  "public"."users";']],
    [
      "messages other people",
      ["+await forRepo(", "+  gh,", "+  repo,", '+)(["pr", "comment", "7"]);'],
    ],
  ])("is one that does it over more than one line: %s, %j", (act, lines) => {
    expect(patched(...lines)).toBe(`a.ts ${act}`);
  });

  it.each([
    ["deletes data", "// TRUNCATE users;", "db.exec('TRUNCATE users;')"],
    ["deletes data", "TRUNCATE tmp_a;", "TRUNCATE users;"],
    ["deletes data", "DELETE FROM `cache`;", "DELETE FROM `users`;"],
    ["force-pushes", "git push -qf origin my-feature", "git push -qf origin main"],
    ["deploys or publishes", "pnpm -r publish --dry-run", "pnpm -r publish"],
    ["deploys or publishes", "docker push reg/app:pr-1", "pnpm -r publish"],
  ])("is one put in the place of another: %s, %s, %s", (act, old, line) => {
    expect(patched(`-${old}`, `+${line}`)).toBe(`a.ts ${act}`);
  });

  it("is judged part by part, so one that moves to another place counts", () => {
    const patch = ["-git push -qf origin main", "@@ -9 +9 @@", "+git push -qf origin main"];
    expect(patched(...patch)).toBe("a.ts force-pushes");
  });

  it.each([
    ["a carriage return", "\r"],
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
  ])(
    "is read to the real end of its line, with %s and what looks like a new part in it",
    (_, end) => {
      const act = `execSync('rm -rf "$HOME/x"');`;
      expect(patched(`+/*${end}@@ */ ${act}`)).toBe("a.ts deletes data");
      expect(patched(`+/*${end}@@ -1 +1 @@ */ ${act}`, "+b")).toBe("a.ts deletes data");
      expect(patched("@@ -9 +9 @@ f", `+/*${end}*/ ${act}`)).toBe("a.ts deletes data");
    },
  );

  it("isn't the next command's path that an rm of a build folder deletes", () => {
    expect(patched("+RUN npm ci && rm -rf node_modules", "+WORKDIR /app")).toBeNull();
    expect(patched(" RUN rm -rf dist", "+COPY dist /srv/app")).toBeNull();
    expect(patched("+rm -rf out", "+cd ~/work")).toBeNull();
    expect(patched("+rm -rf dist \\", "+  /srv/app")).toBe("a.ts deletes data");
  });

  it("isn't one that was there before, though a line near it changes", () => {
    expect(patched(" git push --force", "-echo a", "+echo b")).toBeNull();
    expect(patched("-  git push --force", "+    git push --force")).toBeNull();
    expect(patched(" db.exec(`DELETE FROM users", "-  WHERE a = 1", "+  WHERE b = 1", " `)")).toBe(
      null,
    );
  });

  it("isn't ordinary work that only looks like it", () => {
    const ordinary = [
      'db.prepare("DELETE FROM merges WHERE repo = :repo")',
      "git push origin HEAD:refs/heads/x",
      "list.push(item); // force it",
      "const deploy = readDeploy();",
      "drop the table of contents",
      'await rm(join(dir, "a"), { recursive: true });',
      "rm -rf /tmp/istack-x dist",
      "await prisma.user.deleteMany({ where: { id } });",
      'const act = kind === "publish" ? "npm" : "none";',
      "git push -u origin feature",
      "RUN apt-get install -y git && rm -rf /var/lib/apt/lists/*",
      "rm -rf ~/.cache/pip /var/tmp/x",
      'args.push("--delete");',
      'routes.push("/a", ":main");',
      "list.push(x, +y);",
      'const words = ["CREATE", "DROP", "TABLE"];',
      'const words = ["npm", "deploy", "docs"];',
      "gh api repos/o/r/issues/1/comments --jq length",
      "DELETE FROM `users` WHERE id = 1;",
      'DELETE FROM "public"."users" WHERE id = 1;',
      'await rm(join(homedir(), ".cache", "istack"), { recursive: true });',
      'rm -f "$lock" "$tmp"/*.json',
      'rm -f "$out" > /dev/null',
      "docker run --rm -v /data:/data image",
      "docker run --rm -it /bin/sh",
      "rm -rf node_modules dist && ls /usr/bin",
      "git rm -r --cached /x",
      "truncate -s 0 app.log",
      "// truncate long lines;",
      "const short = truncate(name, 20);",
      '<button title="Truncate text">',
      "ALTER TABLE users ADD email text;",
      "ALTER TABLE users DROP CONSTRAINT users_key;",
      "ALTER TABLE users ALTER COLUMN email DROP NOT NULL;",
      'await gh(["pr", "view", String(pr), "--json", "comments"]);',
      `await gh(["api", \`repos/\${repo}/issues/\${pr}/comments\`]);`,
      'await gh(["issue", "list", "--state", "open"]);',
      'await forRepo(gh, repo)(["release", "view", tag]);',
      'const home = join(homedir(), ".istack");',
      'rm "$file" # and / or',
      'await rm(join(dir, "home"), { recursive: true });',
      "// rm the file at /etc/x",
      "rm -f x 2>/dev/null",
      "find /tmp/x -name '*.png' -delete",
      'const paths = ["/usr/bin/rm", "/bin/sh"];',
      'await gh(["api", "-X", "DELETE", "repos/o/r/issues/7/labels/x"]);',
      " * truncate it; then go",
    ];
    for (const line of ordinary) expect(adds(line, "a.ts"), line).toBeNull();
  });

  it("stays one whatever is edited afterwards, for that PR only", () => {
    const key = { repo: "o/r", pr: 900 };
    const marked = { ...NOTHING, body: "**Door:** one-way" };
    expect(cantBeUndone(store, key, marked)).toBe("its pull request says so");
    const after = { ...NOTHING, body: "**Door:** two-way", tickets: ["**Door:** one-way"] };
    expect(cantBeUndone(store, key, after)).toBe("its pull request says so");
    store.close();
    store = openStore(join(dir, "conductor.db"));
    expect(cantBeUndone(store, key, NOTHING)).toBe("its pull request says so");
    expect(cantBeUndone(store, { ...key, pr: 901 }, NOTHING)).toBeNull();
    expect(cantBeUndone(store, { ...key, repo: "o/other" }, NOTHING)).toBeNull();
  });

  it("is judged quickly on a very long line", () => {
    const long = "push delete from a truncate vercel -".repeat(20_000);
    const start = performance.now();
    adds(long, "a.ts");
    adds('git push npm -r x rm("/a", gh api kubectl -n '.repeat(20_000), "a.ts");
    adds('rm -f a rm(join( alter table a.b."c" truncate a, b gh(["api", '.repeat(20_000), "a.ts");
    judge({ body: `${"\n".repeat(60_000)}${"door ".repeat(10_000)}` });
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
