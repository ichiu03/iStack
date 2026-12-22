// The window's one script: hands the page and the bridge to the core.
import type { IstackBridge } from "./bridge.ts";
import { startCore } from "./window/core.ts";

declare global {
  interface Window {
    istack: IstackBridge;
  }
}

startCore(document.getElementById("app") as HTMLElement, window.istack);
