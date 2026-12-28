// The build of the app the e2e tests open: this folder's, or the packaged iStack.app that ISTACK_APP
// names (`pnpm e2e:mac`).
import { join, resolve } from "node:path";
import { _electron as electron } from "@playwright/test";

const packaged = process.env.ISTACK_APP;
const target = packaged
  ? { executablePath: join(packaged, "Contents/MacOS/iStack"), args: [] }
  : { args: [resolve(import.meta.dirname, "..")] };

/**
 * That build's engine, for `node` to run, when it isn't the one in this folder's dist/: the app
 * takes only an engine of its own build.
 */
export const engineEntry = packaged ? join(import.meta.dirname, "packaged-engine.ts") : undefined;

/** Opens it. No GPU: on headless CI Chromium's GPU process crashes at start-up and can swallow a click. */
export const launchApp = (env: Record<string, string>, more: string[] = []) =>
  electron.launch({ ...target, args: [...target.args, "--disable-gpu", ...more], env });
