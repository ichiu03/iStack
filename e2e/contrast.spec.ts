// What the check of contrast measures of a line that a box cuts off, in the real window: it passes over
// no line that nobody can scroll into view.
import { contrasts } from "./contrast.ts";
import { expect, TICKETS, test } from "./window.ts";

test("a line cut off by a box is measured, but at the edge of a list that can be scrolled", async ({
  open,
}) => {
  const s = await open({ look: "midnight", issues: TICKETS, reviews: false });
  await s.page.evaluate(() => {
    const over = document.createElement("div");
    const css = { position: "fixed", inset: "0", zIndex: "9999", background: "white" };
    Object.assign(over.style, css);
    for (const overflow of ["hidden", "auto", "clip"]) {
      const [box, line, rest] = [0, 0, 0].map(() => document.createElement("div"));
      if (!box || !line || !rest) return;
      Object.assign(box.style, { overflow, height: "12px", width: "300px", margin: "20px" });
      Object.assign(line.style, { font: "20px/30px sans-serif", color: "#ddd" });
      line.textContent = `cut by ${overflow}`;
      rest.style.height = "100px";
      box.append(line, rest);
      over.append(box);
    }
    document.body.append(over);
  });
  const pale = (await contrasts(s.page)).filter(({ what }) => what.includes("cut by"));
  expect(pale.map(({ what }) => /cut by \w+/.exec(what)?.[0])).toEqual([
    "cut by hidden",
    "cut by clip",
  ]);
  for (const { ratio } of pale) expect(ratio).toBeLessThan(2);
  await s.close();
});
