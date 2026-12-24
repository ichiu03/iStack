// What is pressed must not move before it is let go, or the click misses it. While a button is held down
// the browser can send a move of its own, with no button in it, when what is under the pointer shifts.
// The events are sent here in one go, so nothing goes by how busy the machine is.
import { expect, IDS, LOOKS, TICKETS, test } from "./window.ts";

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
