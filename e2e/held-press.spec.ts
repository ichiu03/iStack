// What is pressed must not move before it is let go, or the click misses it. While a button is held down
// the browser can send a move of its own, with no button in it, when what is under the pointer shifts.
// The events are sent here in one go, so nothing goes by how busy the machine is.
import { expect, IDS, LOOKS, type Setup, type Shown, TICKETS, test } from "./window.ts";

for (const look of LOOKS) {
  test(`${look}: a move the user didn't make isn't taken for letting go`, async ({ open }) => {
    const s = await open({ look, issues: TICKETS });
    const bar = s.by(IDS.input);
    await bar.fill("Search is slow on my longest list. ".repeat(12));
    const tall = () => bar.evaluate((one) => one.clientHeight);
    const before = await tall();
    const move = (clientX: number, buttons = 0) =>
      s.page.evaluate(
        async (how) => {
          document.dispatchEvent(new PointerEvent("pointermove", { ...how, clientY: 90 }));
          await new Promise((later) => setTimeout(later)); // the bar is refitted a moment later
        },
        { clientX, buttons },
      );
    await s.page.evaluate((action) => {
      const down = { clientX: 80, clientY: 90, buttons: 1 };
      document.dispatchEvent(new PointerEvent("pointerdown", down));
      document.querySelector<HTMLElement>(`[data-testid="${action}"]`)?.focus();
    }, IDS.action);
    await move(80);
    expect(await tall()).toBe(before);
    await move(81, 1); // the hand drifts while it holds
    await move(81);
    expect(await tall()).toBe(before);
    await move(82); // a real one, after a release that something else took
    expect(await tall()).toBeLessThan(before);
  });
}

type Sent = [type: "pointerdown" | "pointermove" | "pointerup", clientX: number];

for (const look of LOOKS) {
  /** A bar with many lines, and what the mouse does to it. */
  async function pressed(open: (setup: Setup) => Promise<Shown>) {
    const s = await open({ look, issues: TICKETS });
    const bar = s.by(IDS.input);
    await bar.fill("Search is slow on my longest list. ".repeat(12));
    /**
     * Sends those events in one go and turns to a button. Says how tall the bar is once every timer
     * they set has run.
     */
    const after = (...events: Sent[]) =>
      s.page.evaluate(
        async ({ events, action, input }) => {
          const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
          for (const [type, clientX] of events) {
            const buttons = type === "pointerdown" ? 1 : 0;
            document.dispatchEvent(new PointerEvent(type, { clientX, clientY: 90, buttons }));
          }
          find(action)?.focus();
          await new Promise((later) => setTimeout(later));
          return find(input)?.clientHeight ?? 0;
        },
        { events, action: IDS.action, input: IDS.input },
      );
    return { after, before: await bar.evaluate((one) => one.clientHeight) };
  }

  test(`${look}: a press that begins right after another holds the bar until it is let go itself`, async ({
    open,
  }) => {
    const { after, before } = await pressed(open);
    // The first is let go by a move and by its own release: neither may end the second.
    const first: Sent[] = [
      ["pointerdown", 80],
      ["pointermove", 82],
      ["pointerup", 82],
    ];
    expect(await after(...first, ["pointerdown", 84])).toBe(before);
    expect(await after()).toBe(before);
    expect(await after(["pointerup", 84])).toBeLessThan(before);
  });

  test(`${look}: a press that is let go, with none after it, lets the bar shrink`, async ({
    open,
  }) => {
    const { after, before } = await pressed(open);
    expect(await after(["pointerdown", 80])).toBe(before);
    expect(await after(["pointerup", 80])).toBeLessThan(before);
  });
}
