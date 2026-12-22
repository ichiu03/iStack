// Contrast as WCAG 2 defines it, for every piece of text on show: relative luminance of sRGB
// colours, and the ratio of two. Behind text over a gradient or an image, its background colour counts.
import type { Page } from "@playwright/test";

export const contrasts = (page: Page) =>
  page.evaluate(() => {
    // The browser itself turns any colour it computes (oklch, color-mix) into sRGB bytes.
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const parse = (colour: string): number[] => {
      if (!canvas) return [0, 0, 0, 1];
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], under: number[], opacity = 1) => {
      const a = (top[3] ?? 1) * opacity;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * a + (under[i] ?? 0) * (1 - a)).concat(1);
    };
    const behind = (element: Element | null): number[] =>
      element
        ? over(parse(getComputedStyle(element).backgroundColor), behind(element.parentElement))
        : [255, 255, 255, 1];
    const faded = (element: Element | null): number =>
      element ? Number(getComputedStyle(element).opacity) * faded(element.parentElement) : 1;
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: number[], b: number[]) => {
      const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (high + 0.05) / (low + 0.05);
    };
    return [...document.querySelectorAll("#app *")]
      .filter(
        (element) =>
          (element as HTMLElement).checkVisibility?.({ visibilityProperty: true }) &&
          !element.closest("[aria-hidden='true'], :disabled") &&
          [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()),
      )
      .map((element) => {
        const back = behind(element);
        const fore = over(parse(getComputedStyle(element).color), back, faded(element));
        const text = element.textContent?.trim().slice(0, 40);
        return { what: `${element.tagName} "${text}"`, ratio: ratio(fore, back) };
      });
  });
