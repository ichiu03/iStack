// The end of a session: with merging by itself on, quitting first has the engine make the report the
// user finds when they come back (engine/src/api.ts, CatchUp). What it does to the app and the engine
// is passed in, so it is tested without Electron.

export interface SessionEndDeps {
  /** Whether merging by itself is on, as far as is known now: with it off, nothing waits. */
  isOn(): boolean;
  /** Asks the engine for the report. */
  report(): Promise<unknown>;
  /** Takes the app's windows out of sight; none may be left. */
  hide(): void;
  /** Quits the app, which tells `quitting` again. */
  quit(): void;
}

/** How long a quit waits for the report. The engine gives GitHub 5 s of it. */
export const WAIT_MS = 6_000;

export interface SessionEnd {
  /** For each time the app is about to quit, however that came about: holds it back until the end. */
  quitting(event: { preventDefault(): void }): void;
  /** Whether the app is on its way out, so nobody sees what still reaches its hidden window. */
  leaving(): boolean;
  /** The computer is shutting down, or its user logging out, which a waiting app would stop. */
  shutdown(): void;
}

export function sessionEnd({ isOn, report, hide, quit }: SessionEndDeps): SessionEnd {
  let leaving = false;
  let asked = false;
  let shuttingDown = false;
  /** Ends the wait there is: quits, once. */
  let end: (() => void) | null = null;

  function wait(made: Promise<unknown>): void {
    const timer = setTimeout(() => end?.(), WAIT_MS);
    end = () => {
      clearTimeout(timer);
      end = null;
      quit();
    };
    made.then(() => end?.());
  }

  return {
    quitting(event) {
      leaving = true;
      if (!asked && isOn()) {
        asked = true;
        // The engine outlives the app, so it can still finish a report nobody waits for. One it
        // can't make is told by the next one.
        const made = report().catch(() => {});
        if (shuttingDown) return;
        hide();
        wait(made);
      }
      if (end) event.preventDefault(); // also for another quit while the first one waits
    },
    leaving: () => leaving,
    shutdown() {
      shuttingDown = true;
      end?.();
    },
  };
}
