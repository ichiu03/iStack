// Entry point for `.github/workflows/proof.yml`: `node ci/post-proof.ts`, configured by the
// environment the workflow sets (GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL,
// GITHUB_SERVER_URL and RUN_ID, the CI run that finished).
import { type GitHub, postProof } from "./proof-comment.ts";

function required(name: string, pattern: RegExp): string {
  const value = process.env[name] ?? "";
  if (!pattern.test(value)) throw new Error(`${name} is missing or malformed`);
  return value;
}

function client(api: string, token: string): GitHub {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${api}${path}`, {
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
      const response = await fetch(location);
      if (!response.ok) throw new Error(`artifact download: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

const https = /^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/;
const github = client(required("GITHUB_API_URL", https), required("GITHUB_TOKEN", /^\S+$/));
const site = {
  server: required("GITHUB_SERVER_URL", https),
  repo: required("GITHUB_REPOSITORY", /^[\w.-]+\/[\w.-]+$/),
};
console.log(await postProof(github, site, Number(required("RUN_ID", /^\d+$/))));
