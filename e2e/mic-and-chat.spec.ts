// The microphone and the way back to Alfred's chat, in every look. No test here starts the Mac's
// dictation: what would ask for it only writes that down.
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

/** What the page tells of itself, in the order main hears it, dictation asked for included. */
type Told = { told: string[] };

/**
 * Has the page tell main of each press of the microphone, of the bar's field getting and losing
 * focus, and of the three frames after a press. They come over the same line as the request to
 * dictate, so main hears them in order.
 */
async function listen({ app, page }: Shown): Promise<void> {
  const safe = await app.evaluate(({ BrowserWindow, ipcMain, Menu }) => {
    const told: string[] = [];
    Object.assign(globalThis, { told });
    const ask = (action: string) => void told.push(action);
    Object.assign(Menu, { sendActionToFirstResponder: ask });
    Object.defineProperty(process, "platform", { value: "darwin" }); // CI is Linux
    ipcMain.removeHandler("conductor:log");
    ipcMain.handle("conductor:log", (_event, what: string) => void told.push(what));
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    // The window stays behind the user's own, where it must draw all the same.
    contents?.setBackgroundThrottling(false);
    Object.assign(contents ?? {}, { focus: () => {} });
    return Menu.sendActionToFirstResponder === ask;
  });
  expect(safe).toBe(true); // else a press would start real dictation
  await page.evaluate(
    ({ input, dictate }) => {
      const tell = (what: string) => void window.istack.log(what as never);
      const on = (event: Event, id: string) =>
        (event.target as Element).closest(`[data-testid="${id}"]`) !== null;
      const frames = (left: number) => {
        if (left === 0) return;
        requestAnimationFrame(() => {
          tell("frame");
          frames(left - 1);
        });
      };
      document.addEventListener("focusin", (event) => on(event, input) && tell("focus"));
      document.addEventListener("focusout", (event) => on(event, input) && tell("blur"));
      const pressed = (event: Event) => {
        if (!on(event, dictate)) return;
        tell("press");
        frames(3);
      };
      document.addEventListener("click", pressed, true);
    },
    { input: IDS.input, dictate: IDS.dictate },
  );
}

/** What main heard since the last time, once all three frames were drawn. */
async function heard({ app }: Shown): Promise<string[]> {
  const read = () => app.evaluate(() => (globalThis as unknown as Told).told);
  const frames = async () => (await read()).filter((one) => one === "frame").length;
  await expect.poll(frames).toBe(3);
  await expect.poll(read).toContain("startDictation:");
  return app.evaluate(() => (globalThis as unknown as Told).told.splice(0));
}

const ASKED = ["frame", "frame", "startDictation:"];

/** What can be opened over the chat, and its button. */
const OVER = [
  ["report", IDS.openReport],
  ["settings", IDS.openSettings],
  ["results", IDS.openResults],
] as const;
const TYPED = "Make it smaller";

const closers = ({ page, by }: Shown) => ({
  esc: () => page.keyboard.press("Escape"),
  x: () => by(IDS.panelClose).click(),
});

/** Opens Alfred's chat by sending #21 back, with an answer half typed. */
async function openChat(shown: Shown): Promise<void> {
  await shown.select(21);
  await shown.action("sendBack").click();
  await expect(shown.panel("alfred")).toBeVisible();
  await shown.by(IDS.input).fill(TYPED);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("the microphone asks macOS once the page has drawn with the caret in the field", async ({
      open,
    }) => {
      const shown = await open({ look, issues: TICKETS });
      const [input, dictate] = [shown.by(IDS.input), shown.by(IDS.dictate)];
      await listen(shown);

      await shown.card(22).focus();
      await dictate.click();
      expect((await heard(shown)).slice(0, 5)).toEqual(["press", "focus", ...ASKED]);
      await expect(input).toBeFocused();

      for (const key of ["Enter", "Space"]) {
        await dictate.focus();
        await dictate.press(key);
        expect((await heard(shown)).slice(0, 6)).toEqual(["blur", "press", "focus", ...ASKED]);
        await expect(input).toBeFocused();
      }
    });

    test("pressed while typing, it never takes the caret from the field", async ({ open }) => {
      const shown = await open({ look, issues: TICKETS });
      const input = shown.by(IDS.input);
      await listen(shown);
      await input.fill("Make search fast");
      await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(5, 11));
      await shown.app.evaluate(() => (globalThis as unknown as Told).told.splice(0));

      await shown.by(IDS.dictate).click();
      const told = await heard(shown);
      expect(told.slice(0, 4)).toEqual(["press", ...ASKED]);
      expect(told).not.toContain("blur");
      const selected = (field: HTMLInputElement) => [field.selectionStart, field.selectionEnd];
      expect(await input.evaluate(selected)).toEqual([5, 11]);
      await shown.page.keyboard.type("lists"); // as dictated words would come
      await expect(input).toHaveValue("Make lists fast");
    });

    test("when no words come, it names the menu that works, and that fits and reads", async ({
      open,
    }) => {
      const shown = await open({ look, issues: TICKETS });
      await shown.page.emulateMedia({ reducedMotion: "reduce" });
      await listen(shown);
      await shown.by(IDS.dictate).click();
      await expect(shown.by(IDS.dictateHint)).toContainText(/Edit menu.*Start Dictation/);
      await expect(shown.by(IDS.dictateHint)).toBeInViewport({ ratio: 0.99 });
      expect(await misfits(shown.page)).toEqual(FITS);
      await legible(shown.page, "the hint");
      await shown.shoot("dictate-hint");
    });

    test("closing what was opened over Alfred's chat shows the chat again, with what was typed", async ({
      open,
    }) => {
      const shown = await open({ look, issues: TICKETS });
      const [input, chat] = [shown.by(IDS.input), shown.panel("alfred")];
      const { esc, x } = closers(shown);
      await openChat(shown);

      for (const [name, button] of OVER) {
        // By key, as in some looks the chat lies over the results' button.
        const press = () => shown.by(button).press("Enter");
        for (const close of name === "results" ? [esc, x] : [esc, x, press]) {
          await press();
          await expect(shown.panel(name)).toBeVisible();
          await expect(chat).toHaveCount(0);
          await close();
          await expect(chat).toBeVisible();
          await expect(shown.panel(name)).toHaveCount(0);
          await expect(input).toHaveValue(TYPED);
          await expect(shown.by(button)).toBeFocused();
        }
      }
      await shown.shoot("chat-again");
    });

    test("one panel on another still leads back to the chat, which Escape closes for good", async ({
      open,
    }) => {
      const shown = await open({ look, issues: TICKETS });
      const { esc, x } = closers(shown);
      await openChat(shown);
      await shown.by(IDS.openReport).click();
      await shown.by(IDS.openSettings).click();
      await expect(shown.panel("settings")).toBeVisible();
      await esc();
      await expect(shown.panel("alfred")).toBeVisible();
      await esc();
      await expect(shown.by(IDS.panel)).toHaveCount(0);
      await expect(shown.card(21)).toBeFocused(); // where Send back was, as without the detour

      for (const close of [esc, x]) {
        await shown.by(IDS.openReport).click();
        await expect(shown.panel("report")).toBeVisible();
        await close();
        await expect(shown.by(IDS.panel)).toHaveCount(0);
      }
      await expect(shown.by(IDS.input)).toHaveValue(TYPED);
    });
  });
}
