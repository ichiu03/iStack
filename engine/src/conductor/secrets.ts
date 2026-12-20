// A small built-in secret scan of what a run is about to push: common token shapes in any text it
// adds (every new file's bytes, every commit message, the PR's title and body) and file names
// that hold credentials. No dependency; it catches mistakes and the obvious, not a determined
// worker (see docs/architecture.md, "Runs").
import type { Gh } from "../gh.ts";

/**
 * What each pattern finds, in the words a run's reason uses. Every run is bounded and starts at a
 * literal prefix, so a scan stays linear in its input: a worker's file of millions of `a`s mustn't
 * freeze the engine (the scan runs on its main thread). A pattern only needs to see enough of a
 * token to know it, so the shapes end at the shortest length that counts.
 */
const PATTERNS: [string, RegExp][] = [
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22})/],
  ["a GitLab token", /\bglpat-[A-Za-z0-9_-]{20}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["an npm auth token", /_authToken[ \t]{0,8}=[ \t]{0,8}[^\s$]/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  [
    "an AWS secret key",
    /aws_?secret[\w-]{0,32}["']?[ \t]{0,8}[:=][ \t]{0,8}["']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i,
  ],
  ["a private key", /-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY-----/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10}/],
  ["a Stripe key", /\b[sr]k_live_[A-Za-z0-9]{20}/],
  ["a Hugging Face token", /\bhf_[A-Za-z0-9]{30}/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20}/],
  ["an OpenAI API key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a password in a URL", /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]{1,256}:[^\s/@]{1,256}@/i],
];

/**
 * What looks like a secret in the PR's diff or body, as GitHub has them now, or null. Throws when gh
 * can't show them, so a PR nobody could look over never counts as clean. `gh` is bound to its repo.
 */
export async function secretInPr(gh: Gh, pr: number): Promise<string | null> {
  const [diff, body] = await Promise.all([
    gh(["pr", "diff", String(pr)]),
    gh(["pr", "view", String(pr), "--json", "body", "--jq", ".body"]),
  ]);
  return findSecret(`${body}\n${diff}`);
}

/** The first secret-shaped thing in `text`, as what it is, or null. Binary is read as text. */
export function findSecret(text: string): string | null {
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/**
 * Whether a file of this path holds credentials by its name: an env file with values (`.env`,
 * `.env.local`, not an example or template), an SSH key, a certificate store, `.npmrc`,
 * `credentials.json`.
 */
export function isSecretFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  return (
    /^\.env(?:\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/.test(name) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)/.test(name) ||
    /\.(?:pem|p12|pfx|key)$/.test(name) ||
    name === ".npmrc" ||
    name === "credentials.json"
  );
}
