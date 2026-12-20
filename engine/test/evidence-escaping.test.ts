// Hostile PR text on the evidence page and in `pnpm done-check`: plain text only, no terminal
// escapes or reversed lines, length capped, and no link that the engine didn't build from IDs.
import { describe, expect, it } from "vitest";
import { greenWorld, PR_REPO, type PrWorld, prFakeGh } from "../../test-support/pr-fake.ts";
import type { EvidencePage } from "../src/api.ts";
import { doneCheck, plain } from "../src/review/done-check.ts";
import { renderText } from "../src/review/done-cli.ts";
import { readFacts } from "../src/review/facts.ts";

const ESC = "\u001b[31m\u001b]8;;https://evil.example\u0007";
const HOSTILE = `${ESC}<img src=x onerror=alert(1)> <script>alert(1)</script> \u202eevil\u202c [click](https://evil.example) <!-- istack:ci-proof --> @someone`;

function hostileWorld(): PrWorld {
  const world = greenWorld();
  world.pr.title = `Title ${HOSTILE}`;
  world.pr.body = world.pr.body
    .replace("- C1 The engine answers:", `- C1 ${HOSTILE} ${"x".repeat(5000)}`)
    .replace("- Added", `- ${HOSTILE}\u0000\u0008 Added`);
  Object.assign(world.issues[0] as object, {
    title: `Ticket ${HOSTILE}`,
    body: (world.issues[0]?.body ?? "").replace("The engine answers.", `The engine ${HOSTILE}.`),
  });
  world.statuses = [
    {
      context: "test-guard",
      state: "success",
      description: `ok ${ESC}`,
      target_url: "https://evil.example/actions/runs/1",
    },
  ];
  return world;
}

const page = async (world: PrWorld) =>
  doneCheck(
    await readFacts(
      prFakeGh(() => world),
      PR_REPO,
      world.pr.number,
    ),
    null,
  );

/** Every string anywhere in `value`, with the key it sits under. */
function strings(value: unknown, key = ""): [string, string][] {
  if (typeof value === "string") return [[key, value]];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item, key));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => strings(v, k));
  }
  return [];
}

describe("hostile PR text", () => {
  it("reaches the page with no control or bidi-override characters (newlines only in blocks)", async () => {
    const all = strings(await page(hostileWorld()));
    expect(all.length).toBeGreaterThan(20);
    for (const [key, text] of all) {
      expect(text, key).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/u);
      const allowed = key === "testChanges" ? /[^\P{Cc}\n]/u : /\p{Cc}/u;
      expect(text, key).not.toMatch(allowed);
    }
  });

  it("is cut to length", async () => {
    const result = await page(hostileWorld());
    expect(result.pr.title.length).toBeLessThanOrEqual(300);
    expect(result.criteria[0]?.claim?.length).toBeLessThanOrEqual(4000);
    expect(result.criteria[0]?.claim?.endsWith("…")).toBe(true);
  });

  it("never becomes a link: every link is this repo's, built by the engine", async () => {
    const links = strings(await page(hostileWorld())).filter(([key]) => key === "link");
    expect(links.length).toBeGreaterThan(3);
    for (const [, link] of links)
      expect(link.startsWith(`https://github.com/${PR_REPO}/`)).toBe(true);
    expect((await page(hostileWorld())).guard.link).toBeNull(); // its target_url was elsewhere
  });

  it("can't drive the terminal through pnpm done-check", async () => {
    const text = renderText(await page(hostileWorld()));
    expect(text).toContain("<img src=x onerror=alert(1)>"); // shown as text, never interpreted
    expect(text).not.toMatch(/[^\P{Cc}\n]|[\u202a-\u202e\u2066-\u2069]/u);
  });

  it("plain() removes every C0 and C1 control and bidi override, whatever the character", () => {
    const controls = [
      ...Array.from({ length: 0x20 }, (_, i) => i),
      ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i),
      0x202a,
      0x202b,
      0x202c,
      0x202d,
      0x202e,
      0x2066,
      0x2067,
      0x2068,
      0x2069,
    ];
    for (const code of controls) {
      const char = String.fromCodePoint(code);
      expect(plain(`a${char}b`), code.toString(16)).toBe("a b");
    }
    expect(plain("a\nb", 10, true)).toBe("a\nb");
  });

  it("in a PR whose page is fine otherwise still leaves its gates passing", async () => {
    const result: EvidencePage = await page(hostileWorld());
    expect(result).toMatchObject({ gatesPass: true, reasons: ["no review verdict yet"] });
  });
});
