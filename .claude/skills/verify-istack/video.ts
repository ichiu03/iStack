// The video of the practice window: a second, hidden Electron (video-window.mjs) makes it, so it needs no
// program the app doesn't have. The film itself is engine/src/prove/video.ts, which any repo's app shares.
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";
import type { Studio } from "../../../engine/src/prove/video.ts";

export { type Frame, readable, webm } from "../../../engine/src/prove/video.ts";

/** What Electron needs to open where there is no display, and inside a sandbox that is not its own. */
export const electronFlags = (
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): string[] => [
  ...(platform === "linux" && !env.DISPLAY ? ["--ozone-platform=headless"] : []),
  // Chromium's own sandbox can't start inside Claude Code's, which sets this.
  ...(env.SANDBOX_RUNTIME ? ["--no-sandbox"] : []),
];

/** Opens that Electron, whose own files go in `folder`. */
export async function studio(folder: string): Promise<Studio> {
  const app = await electron.launch({
    args: [
      join(import.meta.dirname, "video-window.mjs"),
      ...["--disable-gpu", ...electronFlags(), `--user-data-dir=${join(folder, "video")}`],
    ],
  });
  return { page: await app.firstWindow(), close: () => app.close() };
}
