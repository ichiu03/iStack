// How each line of a ticket was checked and what came out (docs/plans/istack-plus-pstack-build.md, 6.5):
// the fresh agent's own words and pictures, on the finished ticket's page and still there once it
// shipped. The pictures stay on this Mac, in a folder with a size limit (engine/src/try/kept-pictures.ts).
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { both, checked, PASS, PLAN } from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import { freshAgentWorld } from "../../test-support/fresh-agent-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { PR, TICKET } from "../../test-support/review-world.ts";
import { type EvidencePage, ROUTES } from "../src/api.ts";
import type * as deletes from "../src/conductor/delete.ts";
import type { Gh } from "../src/gh.ts";
import type { CheckPlan } from "../src/review/check-answer.ts";
import { tryReview } from "../src/review/port.ts";
import { finishedPage } from "../src/try/finished.ts";
import { keepPictures, picturesOf } from "../src/try/kept-pictures.ts";

const dropped = vi.hoisted(() => [] as string[]);
vi.mock("../src/conductor/delete.ts", async (real) => {
  const all = await real<typeof deletes>();
  const removeAll = (dir: string, place: deletes.Place) => {
    dropped.push(dir);
    return all.removeAll(dir, place);
  };
  return { ...all, removeAll };
});

const FLOW = { timeout: 60_000 };
/** The smallest picture there is. */
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A check that pictures what it sees, says how much there is, and does `more`. */
const pictures = (more = "") => `import { existsSync, symlinkSync, writeFileSync } from "node:fs";
const [, , version] = process.argv;
const there = existsSync(\`\${version}/show.mjs\`);
writeFileSync(\`\${process.env.PICTURES}/seen.png\`, Buffer.from("${DOT}", "base64"));
${more}
console.log("lines shown:", there ? 12 : 0);
process.exit(there ? 0 : 1);
`;
const [K1] = PLAN.checks;
const planOf = (text: string): CheckPlan => ({
  checks: K1 ? [{ ...K1, file: "looks.mjs" }] : [],
  files: [{ name: "looks.mjs", text }],
});
const SCRIPT: CheckerScript = {
  plan: planOf(pictures()),
  acts: both("K1", "looks.mjs"),
  answer: { ...PASS, criteria: PASS.criteria.slice(0, 1) },
};
const SHOWS = { "show.mjs": "console.log(12);\n" };

let m: MergeWorld | undefined;
afterEach(async () => {
  dropped.length = 0;
  await m?.close();
  m = undefined;
});

describe("the page of a finished ticket", FLOW, () => {
  /** As the window asks for it. */
  const page = async (world: MergeWorld) =>
    (await world.ask("POST", ROUTES.evidence, { pr: PR })).body as EvidencePage;

  it("has each line's check, what it printed and what it pictured, also once it shipped", async () => {
    m = await freshAgentWorld(SCRIPT, SHOWS);
    await m.w.review();
    const picture = `data:image/png;base64,${DOT}`;
    const shown = { checked: "Ran it. It printed: lines shown: 12", pictures: [picture] };
    expect((await page(m)).criteria[0]).toMatchObject(shown);
    m.w.inStore((store) => store.setState(FAKE_REPO, TICKET, "merged", new Date()));
    expect((await page(m)).criteria[0]).toMatchObject(shown);
    m.offline();
    expect((await page(m)).criteria[0]).toMatchObject(shown);
    // Nowhere but in the folder for them, which only the user can read; the page's own copy has none.
    const proofs = m.w.file("proofs");
    const kept = readdirSync(proofs, { recursive: true, encoding: "utf8" });
    const [png = ""] = kept.filter((name) => name.endsWith(".png"));
    expect(png).toMatch(new RegExp(`^${FAKE_REPO}/pr-${PR}\\.pictures/[0-9a-f]{40}-C1-1\\.png$`));
    expect(statSync(join(proofs, png, "..")).mode & 0o777).toBe(0o700);
    expect(statSync(join(proofs, png)).mode & 0o777).toBe(0o600);
    const { calls, comments } = m.w.github;
    expect(comments[0]?.body).toContain("lines shown");
    expect(JSON.stringify([calls, m.github.calls, comments])).not.toContain(DOT.slice(0, 40));
  });
});

describe("what a check pictures", FLOW, () => {
  const picturesFrom = async (more: string) => {
    const { agent, input } = await checked(
      { ...SCRIPT, plan: planOf(pictures(more)) },
      { files: SHOWS },
    );
    const { result, pictures: seen = [] } = await tryReview(agent, input);
    expect(result.criteria[0]?.status).toBe("met");
    return seen.map(({ criterion, png }) => [criterion, png.length]);
  };

  it("is kept for its line, up to four, and only what is a picture", async () => {
    const one = Buffer.from(DOT, "base64").length;
    const many = `for (const name of ["a", "b", "c", "d", "e"])
  writeFileSync(\`\${process.env.PICTURES}/\${name}.png\`, Buffer.from("${DOT}", "base64"));
writeFileSync(\`\${process.env.PICTURES}/0.png\`, "no picture");
writeFileSync(\`\${process.env.PICTURES}/1.txt\`, "nor this");`;
    expect(await picturesFrom(many)).toEqual(Array(4).fill(["C1", one]));
  });

  it("is never what a link leads to", async () => {
    const outside = await mkdtemp(join(tmpdir(), "istack-users-"));
    await writeFile(join(outside, "own.png"), Buffer.from(DOT, "base64"));
    const one = Buffer.from(DOT, "base64").length;
    const link = `symlinkSync("${outside}/own.png", \`\${process.env.PICTURES}/a.png\`);`;
    expect(await picturesFrom(link)).toEqual([["C1", one]]);
    const folder = `import { renameSync } from "node:fs";
renameSync(process.env.PICTURES, \`\${process.env.PICTURES}-was\`);
symlinkSync("${outside}", process.env.PICTURES);`;
    expect(await picturesFrom(folder)).toEqual([]);
  });
});

describe("the folder of kept pictures", () => {
  const HEAD = "a".repeat(40);
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(1000)]);
  const of = (ticketsFile: string, pr: number) => ({ ticketsFile, repo: "o/r", pr });
  const home = async () => join(await mkdtemp(join(tmpdir(), "istack-kept-")), "conductor.db");
  const keep = (file: string, pr: number, most?: number) =>
    keepPictures({ ...of(file, pr), head: HEAD }, [{ criterion: "C1", png }], most);

  it("stays under its limit: the oldest go first, moved out of the way before they are deleted", async () => {
    const file = await home();
    const at = (pr: number) => join(file, "..", "proofs", "o/r", `pr-${pr}.pictures`);
    for (const pr of [1, 2, 3]) {
      await keep(file, pr);
      const [name = ""] = await readdir(at(pr));
      await utimes(join(at(pr), name), pr, pr);
    }
    // A finished ticket's page holds GitHub's own pictures: it stays, without them.
    const page = join(file, "..", "proofs", "o/r", "pr-9.json");
    const shot = { name: "a.png", picture: `data:image/png;base64,${"A".repeat(2000)}` };
    await writeFile(page, JSON.stringify({ criteria: [{ id: "C1", proof: [shot] }] }));
    await utimes(page, 0, 0);
    dropped.length = 0;
    await keep(file, 4, 2500);
    expect([1, 2, 3, 4].filter((pr) => existsSync(at(pr)))).toEqual([3, 4]);
    expect(dropped).toEqual(expect.arrayContaining([at(1), at(2)]));
    const { default: left } = await import(page, { with: { type: "json" } });
    expect(left).toEqual({ criteria: [{ id: "C1", proof: [{ name: "a.png" }] }] });
  });

  it("holds a pull request's last check only, and gives none of another commit", async () => {
    const file = await home();
    await keep(file, 1);
    expect([...(await picturesOf(of(file, 1), HEAD)).keys()]).toEqual(["C1"]);
    expect((await picturesOf(of(file, 1), "b".repeat(40))).size).toBe(0);
    await keepPictures({ ...of(file, 1), head: "b".repeat(40) }, []);
    expect((await picturesOf(of(file, 1), HEAD)).size).toBe(0);
  });

  it("gives a page none for a line it says nothing of", async () => {
    const file = await home();
    const both = ["C1", "C2"].map((criterion) => ({ criterion, png }));
    await keepPictures({ ...of(file, 1), head: HEAD }, both);
    const criteria = [
      { id: "C1", checked: "Ran it.", proof: [] },
      { id: "C2", proof: [] },
    ];
    const page = JSON.stringify({ pr: { head: HEAD }, criteria });
    await writeFile(join(file, "..", "proofs", "o/r", "pr-1.json"), page);
    const offline = () => Promise.reject(new Error("offline"));
    const read = { gh: { api: offline } as unknown as Gh, read: offline, shipped: true };
    const [first, second] = (await finishedPage({ ...of(file, 1), ...read })).criteria;
    expect(first?.pictures).toHaveLength(1);
    expect(second).not.toHaveProperty("pictures");
  });

  it("costs no review its verdict when it can't be written", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const file = await home();
    await mkdir(join(file, "..", "proofs"));
    await writeFile(join(file, "..", "proofs", "o"), "in the way");
    await keep(file, 1);
    expect(said).toHaveBeenCalledWith(expect.stringContaining("pictures of PR #1 not kept"));
    said.mockRestore();
  });
});
