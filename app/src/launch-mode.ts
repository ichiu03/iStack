// Test and agent launches set ISTACK_NO_FOCUS=1 so the window never pulls the user off what
// they're doing, nor covers it. Normal launches show and focus the window as usual.

export interface LaunchMode {
  /** Show and focus the window; when false it never activates the app. */
  takeFocus: boolean;
  /** macOS only: run as an accessory app (no Dock icon), whose window is never put on screen. */
  accessory: boolean;
}

export function launchMode(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): LaunchMode {
  const quiet = env.ISTACK_NO_FOCUS === "1";
  return { takeFocus: !quiet, accessory: quiet && platform === "darwin" };
}
