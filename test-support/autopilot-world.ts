// Turning autopilot on and off in tests, over an engine's routes as the window does it: on approvals that
// start work (starts-world.ts), and on a ticket whose pull request is in review (merge-world.ts).
import { type AutopilotView, ROUTES, UNDO_MS } from "../engine/src/api.ts";
import { offerNow, turnOn } from "../engine/src/conductor/autopilot.ts";
import type { Act } from "./fake-resuming-claude.ts";
import { FAKE_REPO, issue } from "./github-fake.ts";
import { type MergeWorld, mergeWorld } from "./merge-world.ts";
import { oneOwnerWorld } from "./one-owner-world.ts";
import type { answer } from "./review-world.ts";
import { startsWorld } from "./starts-world.ts";
import { DOCS_TICKET } from "./worker-fake.ts";

type Answer = { status: number; body: unknown };

const controls = (
  get: () => Promise<AutopilotView>,
  post: (path: string, body: object) => Promise<Answer>,
) => ({
  view: get,
  isOn: async () => (await get()).on !== null,
  /** The user's yes to what is offered now: a press unless `yes` says otherwise. */
  turnOn: async (yes: object = { bed: false }) =>
    post(ROUTES.autopilotOn, { version: (await get()).offer?.version, ...yes }),
  /** The same press, which has to be taken. */
  async press() {
    const { version } = (await get()).offer ?? {};
    const { status } = await post(ROUTES.autopilotOn, { version, bed: false });
    if (status !== 200) throw new Error(`autopilot wasn't turned on: ${status}`);
  },
  turnOff: () => post(ROUTES.autopilotOff, {}),
});

/** Three small docs tickets, #7 to #9, that wait for the user's approval; the second one's body as given. */
export async function approvalsWorld(eight?: { body: string }) {
  const [seven, second, nine] = [7, 8, 9].map((number) => issue(number, DOCS_TICKET));
  if (!seven || !second || !nine) throw new Error("no tickets");
  const w = await startsWorld(seven, { ...second, ...eight }, nine);
  return {
    ...w,
    ...controls(() => w.get<AutopilotView>(ROUTES.autopilot), w.post),
    /** The numbers of the tickets whose runs started, in that order. */
    started: () => w.runs.map(({ context }) => context.attempt.number),
    /** Approves a ticket and looks at the starts once its undo time is over. */
    async due(number: number) {
      await w.approve(number);
      w.pass(UNDO_MS);
      await w.poll();
    },
  };
}
export type ApprovalsWorld = Awaited<ReturnType<typeof approvalsWorld>>;

/** What a reviewer says of a change with more than low risk, for its pass to count. */
export const SAFE: Parameters<typeof answer>[2] = {
  safety: { status: "proven", fact: "it adds one page", why: "seen" },
};

/** Autopilot's switch on a world whose ticket is in review. */
export const switchOf = (m: MergeWorld) =>
  controls(
    async () => (await m.ask("GET", ROUTES.autopilot)).body as AutopilotView,
    (path, body) => m.ask("POST", path, body),
  );

/** The ticket whose pull request is open, reviewed with `answers`. */
export async function prWorld(...args: Parameters<typeof mergeWorld>) {
  const m: MergeWorld = await mergeWorld(...args);
  return { ...m, ...switchOf(m) };
}
export type PrWorld = Awaited<ReturnType<typeof prWorld>>;

/** #7 at that risk, approved, its agent to act so in each run, with autopilot on; and what the user was `told` first. */
export async function ownedWorld(risk: "low" | "high", ...acts: Act[]) {
  const w = await oneOwnerWorld(...acts);
  const others = DOCS_TICKET.filter((label) => !label.startsWith("risk:"));
  w.github.issue = issue(7, [...others, `risk:${risk}`]);
  await w.sync();
  await w.approve();
  const told = w.read((store) => {
    const offer = offerNow(store, FAKE_REPO);
    if (!offer) throw new Error("nothing to cover");
    turnOn(store, FAKE_REPO, { version: offer.version, bed: false }, w.clock.now);
    return offer.says;
  });
  return { ...w, told };
}
export type OwnedWorld = Awaited<ReturnType<typeof ownedWorld>>;
