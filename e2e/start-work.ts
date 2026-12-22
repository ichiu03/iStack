// A ticket approved in the window before this one, where approving didn't start it.
import { expect, IDS, REPO, type Shown } from "./window.ts";

/** Leaves #`n` as that window did, approved with no start queued, then presses Start work. */
export async function startWork(s: Shown, n: number): Promise<void> {
  await expect(s.cardIn("needs_yes", n)).toBeVisible();
  await s.w.plan({ [n]: ["held-pr"] }); // it keeps working until told to go on
  s.store((store) => {
    store.approveBody(REPO, n);
    store.setState(REPO, n, "approved", new Date());
  });
  await expect(s.cardIn("working", n)).toBeVisible();
  await s.select(n);
  await expect(s.by(IDS.because)).toContainText("nothing has started it");
  await s.action("run").click();
  await expect(s.by(IDS.latest)).toContainText(`working on #${n}`, { timeout: 40_000 });
}
