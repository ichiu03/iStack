// The GitHub REST client and settings the `ci/` entry points run with, read from the environment the
// workflow sets (GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_SERVER_URL and RUN_ID).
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
    if (response.status >= 400) throw new Error(`${method} ${path}: HTTP ${response.status}`);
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
