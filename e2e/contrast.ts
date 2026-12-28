// Contrast as WCAG 2 defines it, for every piece of text on show, a field's own or its placeholder
// included, against the pixels behind it: a
// look may put text on a gradient or a picture, which no computed style tells. A quarter of them may
// be worse than the figure given: the shadow or edge that only a text's box touches.
import type { Page } from "@playwright/test";

// Not `*::first-letter`: that has the browser build each text anew, after which it moves a list that is
// scrolled, so the pixels are of another place. A first letter takes its text's colour anyway.
const NO_TEXT = `*, *::before, *::after {
  color: transparent !important; -webkit-text-fill-color: transparent !important;
  text-shadow: none !important; caret-color: transparent !important; }
*::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; }`;

export async function contrasts(page: Page): Promise<{ what: string; ratio: number }[]> {
  // A constructed sheet: the window's CSP blocks the one Playwright's own option would add.
  await page.evaluate((css) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [sheet];
  }, NO_TEXT);
  const behind = await page.screenshot({ scale: "css", animations: "disabled" });
  await page.evaluate(() => {
    document.adoptedStyleSheets = [];
    // Text whose colour has a transition would come back slowly, and be measured on its way.
    for (const one of document.getAnimations()) if (one instanceof CSSTransition) one.finish();
  });
  return page.evaluate(async (base64) => {
    type Rgb = [number, number, number];
    const canvasOf = (width: number, height: number) => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width, height });
      return canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    };
    const bytes = Uint8Array.from(atob(base64), (one) => one.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const shot = canvasOf(bitmap.width, bitmap.height);
    shot.drawImage(bitmap, 0, 0);
    // The browser itself turns any colour it computes (oklch, color-mix) into sRGB bytes.
    const swatch = canvasOf(1, 1);
    const parse = (colour: string) => {
      swatch.clearRect(0, 0, 1, 1);
      swatch.fillStyle = colour;
      swatch.fillRect(0, 0, 1, 1);
      return [...swatch.getImageData(0, 0, 1, 1).data] as [...Rgb, number];
    };
    const faded = (element: Element | null): number =>
      element ? Number(getComputedStyle(element).opacity) * faded(element.parentElement) : 1;
    const luminance = (rgb: Rgb) => {
      const [r, g, b] = rgb.map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as Rgb;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: Rgb, b: Rgb) => {
      const [x, y] = [luminance(a), luminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    /** Whether a person can scroll what it holds up and down. */
    const scrolls = (element: Element) =>
      /auto|scroll/.test(getComputedStyle(element).overflowY) &&
      element.scrollHeight > element.clientHeight;
    /** The part of a text's box that its lists and cards don't cut off; or only those `cuts` says. */
    const uncut = (element: Element | null, box: DOMRect, cuts = (_: Element) => true): DOMRect => {
      if (!element) return box;
      const { overflowX, overflowY } = getComputedStyle(element);
      if ((overflowX === "visible" && overflowY === "visible") || !cuts(element))
        return uncut(element.parentElement, box, cuts);
      const edge = element.getBoundingClientRect();
      const [x, y] = [Math.max(box.x, edge.x), Math.max(box.y, edge.y)];
      const width = Math.max(0, Math.min(box.right, edge.right) - x);
      const height = Math.max(0, Math.min(box.bottom, edge.bottom) - y);
      return uncut(element.parentElement, new DOMRect(x, y, width, height), cuts);
    };
    /** The middle of a text's box, when that text is what shows there. */
    const shows = (element: Element, box: DOMRect) => {
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return (
        box.width > 1 && box.height > 1 && !!at && (element.contains(at) || at.contains(element))
      );
    };
    /** The part of a text's box, whose middle shows, that no panel over it covers from a side. */
    const uncovered = (element: Element, box: DOMRect): DOMRect => {
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const own = (atX: number, atY: number) => {
        const top = document.elementFromPoint(atX, atY);
        return !!top && (element.contains(top) || top.contains(element));
      };
      /** How far from the middle it shows, one way, up to the box's edge. */
      const reach = (most: number, shows: (by: number) => boolean) => {
        let by = 0;
        while (by + 1 < most && shows(by + 1)) by += 1;
        return by + 1 < most ? by : most;
      };
      const [wide, high] = [box.width / 2, box.height / 2];
      const left = x - reach(wide, (by) => own(x - by, y));
      const right = x + reach(wide, (by) => own(x + by, y));
      const top = y - reach(high, (by) => own(x, y - by));
      const bottom = y + reach(high, (by) => own(x, y + by));
      return new DOMRect(left, top, right - left, bottom - top);
    };
    /** The contrast with all but the worst quarter of the pixels in a text's box. */
    const measure = (element: Element, box: DOMRect, colour = getComputedStyle(element).color) => {
      const [r, g, b, alpha] = parse(colour);
      const a = (alpha / 255) * faded(element);
      const size = [Math.ceil(box.width), Math.ceil(box.height)] as const;
      const { data } = shot.getImageData(Math.floor(box.x), Math.floor(box.y), ...size);
      const ratios: number[] = [];
      for (let i = 0; i < data.length; i += 4) {
        const back = [data[i], data[i + 1], data[i + 2]] as Rgb;
        const mix = (top: number, under: number) => top * a + under * (1 - a);
        ratios.push(ratio([mix(r, back[0]), mix(g, back[1]), mix(b, back[2])], back));
      }
      return ratios.sort((x, y) => x - y)[Math.floor(ratios.length / 4)] ?? 0;
    };
    /** The part of a text's first line that shows, or null when it is blank, hidden, cut off or covered. */
    const shown = (text: Node, element: Element): DOMRect | null => {
      const range = document.createRange();
      range.selectNodeContents(text);
      const [line] = range.getClientRects();
      const box = line && uncut(element, line);
      const seen = box && element.checkVisibility({ visibilityProperty: true });
      if (!seen || !shows(element, box)) return null;
      const part = uncovered(element, box);
      // A strip of it between two panels can't be read, nor one at the edge of a list, until that is
      // scrolled. What any other box cuts off stays so: what shows of that is all there is to read.
      const most = uncut(element, line, (one) => !scrolls(one));
      return part.height * 2 < most.height ? null : part;
    };
    type Field = HTMLInputElement | HTMLTextAreaElement;
    /** The text in a field, not its edge nor the room around it: an <input>'s one line is in its middle. */
    const textIn = (input: Field) => {
      const { x, y, width, height } = input.getBoundingClientRect();
      const css = getComputedStyle(input);
      const px = (...values: string[]) =>
        values.reduce((sum, one) => sum + Number.parseFloat(one), 0);
      const left = px(css.borderLeftWidth, css.paddingLeft);
      const inner = width - left - px(css.borderRightWidth, css.paddingRight);
      if (input instanceof HTMLInputElement) {
        const tall = Math.min(height, px(css.fontSize) * 1.2);
        return new DOMRect(x + left, y + (height - tall) / 2, inner, tall);
      }
      const top = px(css.borderTopWidth, css.paddingTop);
      const lines = height - top - px(css.borderBottomWidth, css.paddingBottom);
      return new DOMRect(x + left, y + top, inner, lines);
    };
    /** What a field that can be used holds, or its placeholder: neither is a text node. */
    const field = (input: Field) => {
      const box = uncut(input, textIn(input));
      if (input.disabled || !shows(input, box)) return [];
      const [what, part] = input.value ? ["text", null] : ["placeholder", "::placeholder"];
      const { color } = getComputedStyle(input, part);
      const ratio = Number(measure(input, box, color).toFixed(2));
      return [{ what: `${input.tagName} ${what}`, ratio }];
    };
    // A note that counts down is seen though it is kept from a screen reader.
    const NOT_READ = `[aria-hidden='true']:not(:has([data-testid='note']), [data-testid='note'])`;
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const all: { what: string; ratio: number }[] = [];
    while (texts.nextNode()) {
      const { textContent, parentElement: element } = texts.currentNode;
      const exempt = !textContent?.trim() || element?.closest(`:disabled, ${NOT_READ}`);
      const box = element && !exempt && shown(texts.currentNode, element);
      if (!box) continue;
      const what = `${element.tagName}.${element.getAttribute("class")} "${textContent?.slice(0, 40)}"`;
      all.push({ what, ratio: Number(measure(element, box).toFixed(2)) });
    }
    // A checkbox has a value too ("on"), but no text.
    const holdsText = "input:not([type=checkbox]), textarea";
    const fields = [...document.querySelectorAll<Field>(holdsText)];
    return [...all, ...fields.flatMap(field)];
  }, behind.toString("base64"));
}
