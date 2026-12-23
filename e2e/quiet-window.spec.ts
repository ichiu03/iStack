// The window of a test or an agent (ISTACK_NO_FOCUS=1): on a Mac it is never on the user's screen,
// and it still draws and answers.
import { expect, IDS, type Shown, TICKETS, test } from "./window.ts";

const MAC = process.platform === "darwin";
/** Whether each window is on screen. */
const onScreen = ({ app }: Shown) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((one) => one.isVisible()));

test("a quiet window is never on a Mac's screen, whatever is done to it, and still draws", async ({
  open,
}) => {
  const s = await open({ look: "midnight", issues: TICKETS });
  // Elsewhere it is shown: catch-up.spec.ts has a quit take it out of sight.
  await expect.poll(() => onScreen(s)).toEqual([!MAC]);

  await s.select(21);
  await s.by(IDS.input).fill("Make it smaller");
  const drawn = await s.page.evaluate(
    () =>
      new Promise<number>((done) => {
        let frames = 0;
        const next = () => (++frames < 10 ? requestAnimationFrame(next) : done(frames));
        requestAnimationFrame(next);
      }),
  );
  expect(drawn).toBe(10);
  expect((await s.page.screenshot()).length).toBeGreaterThan(50_000); // a blank one is far smaller

  if (!MAC) return;
  // What would bring any shown window to the front, and take the user's keyboard with it.
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.focus(),
  );
  await s.page.bringToFront();
  expect(await onScreen(s)).toEqual([false]);
});
