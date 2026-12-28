// The window's one script: hands the page and the bridge to the window of all repos.
import type { IstackWindow } from "./bridge.ts";
import { startWindow } from "./window/repos.ts";

declare global {
  interface Window {
    istack: IstackWindow;
  }
}

startWindow(document.getElementById("app") as HTMLElement, window.istack);
