// The hidden Electron that makes a video of pictures (video.ts). Its window is never shown.
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

if (process.platform === "darwin") app.setActivationPolicy("accessory");
// Not awaited: under Playwright the app isn't ready before this file has run to its end.
app.whenReady().then(() => {
  const webPreferences = { backgroundThrottling: false };
  const hidden = new BrowserWindow({ show: false, webPreferences });
  return hidden.loadFile(join(import.meta.dirname, "../../../engine/src/prove/video-page.html"));
});
