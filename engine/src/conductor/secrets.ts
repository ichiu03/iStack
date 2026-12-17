// A small built-in secret scan of what a run is about to push: common token shapes in the lines it
// adds, and `.env` files it adds. No dependency; it catches mistakes and the obvious, not a
// determined worker (see docs/architecture.md, "Runs").

/** What each pattern finds, in the words a run's reason uses. */
const PATTERNS: [string, RegExp][] = [
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["an OpenAI API key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
];

/** An env file with values in it: `.env`, `.env.local` and the like, not an example or template. */
const ENV_FILE = /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/;

/**
 * The first thing in a unified diff (`git diff`) that looks like a secret, as "<what> in <file>",
 * or null. Only added lines count, and every added file named like an env file.
 */
export function scanDiff(diff: string): string | null {
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.replace(/^\+\+\+ (?:b\/)?/, "");
      if (ENV_FILE.test(file)) return `an env file in ${file}`;
      continue;
    }
    if (!line.startsWith("+")) continue;
    const found = PATTERNS.find(([, pattern]) => pattern.test(line));
    if (found) return `${found[0]} in ${file}`;
  }
  return null;
}
