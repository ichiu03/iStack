// The GitHub REST client and settings the `ci/` entry points run with, read from the environment the
// workflow sets (GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_SERVER_URL and RUN_ID).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NO_RULES } from "./broke-main.ts";
import type { GitHub, Site } from "./proof-comment.ts";

export interface Config {
  api: string;
  token: string;
  site: Site;
  runId: number;
}

const HTTPS = /^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/;

/** The settings, each checked against its shape, so nothing malformed reaches a URL or path. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string, pattern: RegExp) => {
    const value = env[name] ?? "";
    if (!pattern.test(value)) throw new Error(`${name} is missing or malformed`);
    return value;
  };
  return {
    api: required("GITHUB_API_URL", HTTPS),
    token: required("GITHUB_TOKEN", /^\S+$/),
    site: {
      server: required("GITHUB_SERVER_URL", HTTPS),
      repo: required("GITHUB_REPOSITORY", /^[\w.-]+\/[\w.-]+$/),
    },
    runId: Number(required("RUN_ID", /^\d+$/)),
  };
}

/**
 * Whether these scripts are the judged repo's own, by the registry in the folder they are in: another repo runs
 * a checkout of iStack (docs/plans/istack-plus-pstack-second-repo.md). True, which guards more, when it can't be read.
 */
export function isOwnRepo(repo: string, root: string): boolean {
  try {
    const registry = readFileSync(join(root, ".istack/agents.yaml"), "utf8");
    const own = /^repo:[^\S\n]*([\w.-]+\/[\w.-]+)(?:\s|$)/m.exec(registry)?.[1];
    return own === undefined || own.toLowerCase() === repo.toLowerCase();
  } catch {
    return true;
  }
}

/**
 * Runs git in `cwd`, with the job's token for a fetch alone, which a private repo wants. It goes in the
 * environment, as a failed command's message, which the guard posts, names its arguments. The empty one takes
 * out the login a checkout may have left: GitHub refuses two.
 */
export function gitIn(cwd: string, { site, token }: Pick<Config, "site" | "token">) {
  const key = `http.${site.server}/.extraheader`;
  const login = Buffer.from(`x-access-token:${token}`).toString("base64");
  const fetching = {
    ...{ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: "" },
    ...{ GIT_CONFIG_KEY_1: key, GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${login}` },
  };
  return (args: string[]): string => {
    const env = { ...process.env, ...(args[0] === "fetch" && fetching) };
    return execFileSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 30 });
  };
}

/** A client for the API at `api`; `fetcher` is injected so tests can see each request. */
export function githubClient(api: string, token: string, fetcher: typeof fetch = fetch): GitHub {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetcher(`${api}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    if (response.status >= 400) {
      const why = (await response.text().catch(() => "")).includes(NO_RULES) ? `${NO_RULES}, ` : "";
      throw new Error(`${method} ${path}: ${why}HTTP ${response.status}`);
    }
    return response;
  };
  return {
    get: async (path) => (await call("GET", path)).json(),
    send: async (method, path, body) => void (await call(method, path, body)),
    // The zip answers with a redirect to signed storage; follow it without the token.
    download: async (path) => {
      const location = (await call("GET", path)).headers.get("location");
      if (!location) throw new Error(`GET ${path}: no download location`);
      const response = await fetcher(location);
      if (!response.ok) throw new Error(`artifact download: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}
