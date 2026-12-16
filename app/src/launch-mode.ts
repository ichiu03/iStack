// Test and agent launches set ISTACK_NO_FOCUS=1 so the window never pulls the user off what
// they're doing. Normal launches focus as usual.

export interface LaunchMode {
  /** Show and focus the window; when false it is shown without activating the app. */
  takeFocus: boolean;
  /** macOS only: run as an accessory app (no Dock icon, never activated on launch). */
  accessory: boolean;
}

export function launchMode(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): LaunchMode {
  const quiet = env.ISTACK_NO_FOCUS === "1";
  return { takeFocus: !quiet, accessory: quiet && platform === "darwin" };
}
