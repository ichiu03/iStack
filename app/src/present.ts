// Whether the user can be looking at the window: it is what they have in front of them, on a screen that
// isn't locked. Only then does the time a waiting ticket is open count (window/core-looking.ts).

/** What Electron says of the window. */
export interface WindowNow {
  isFocused(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

/** What Electron says of the screen: "locked" is the one that matters. */
export interface ScreenNow {
  getSystemIdleState(seconds: number): string;
  on(event: "lock-screen" | "unlock-screen", listener: () => void): unknown;
}

const IDLE_S = 60;

/** Asks whether `window` is in front of the user, from now on. */
export function presence(screen: ScreenNow): (window: WindowNow | null) => boolean {
  // Told as it happens on a Mac and on Windows; asked for as well, for a lock from before the app opened.
  let locked = false;
  screen.on("lock-screen", () => {
    locked = true;
  });
  screen.on("unlock-screen", () => {
    locked = false;
  });
  return (window) => {
    if (!window?.isFocused() || !window.isVisible() || window.isMinimized()) return false;
    return !locked && screen.getSystemIdleState(IDLE_S) !== "locked";
  };
}
