// A gh command that fails reaches the window as a sentence; its own words are in the engine's log.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { ROUTES, UNDO_MS } from "../src/api.ts";

const RAW = "Command failed: gh issue view 7 --json number,title -R owner/repo\nHTTP 502";
let w: StartsWorld;
let logged: string[];
beforeEach(async () => {
  w = await startsWorld(issue(7, DOCS_TICKET));
  logged = [];
  vi.spyOn(console, "error").mockImplementation((line) => void logged.push(String(line)));
  w.github.before = async () => {
    throw new Error(RAW);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  return w.close();
});

it("on the ticket that waits for it, and it says that it keeps trying", async () => {
  await w.approve(7);
  w.pass(UNDO_MS);
  await w.poll();
  expect((await w.shown(7)).start).toMatchObject({
    state: "retrying",
    why: "GitHub couldn't be reached. iStack keeps trying.",
  });
  expect(logged.join("\n")).toContain("Command failed: gh issue view 7");
});

it("in the answer to a press", async () => {
  await w.approve(7);
  const answer = await w.post(ROUTES.conductorDispatch, { repo: "owner/repo", number: 7 });
  expect(answer).toMatchObject({
    status: 500,
    body: { error: "GitHub couldn't be reached. Try again." },
  });
  expect(logged.join("\n")).toContain("Command failed: gh issue view 7");
});

it("a ticket sent back says so in a sentence, and the store keeps what it was", async () => {
  const key = { repo: "owner/repo", number: 7 };
  const { waiting } = await w.shown(7);
  await w.post(ROUTES.conductorSendBack, { ...key, version: waiting?.version });
  expect((await w.shown(7)).reason).toBe("It was sent back by the user.");
  const stored = w.inStore((store) => store.routedTicket(key.repo, 7)?.route?.reason);
  expect(stored).toMatch(/^sent back by the user; it was: /);
});
