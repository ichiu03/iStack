// Another home folder for the length of one Vitest test, such as one whose name holds a space.
import { onTestFinished, vi } from "vitest";

export function homeIs(folder: string): void {
  vi.stubEnv("HOME", folder);
  onTestFinished(() => void vi.unstubAllEnvs());
}
