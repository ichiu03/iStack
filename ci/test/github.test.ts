import { describe, expect, it } from "vitest";
import { githubClient, readConfig } from "../github.ts";

const ENV = {
  GITHUB_API_URL: "https://api.github.com",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_TOKEN: "ghs_token",
  GITHUB_REPOSITORY: "owner/repo",
  RUN_ID: "501",
};

describe("readConfig", () => {
  it("reads the workflow's environment", () => {
    expect(readConfig(ENV)).toEqual({
      api: "https://api.github.com",
      token: "ghs_token",
      site: { server: "https://github.com", repo: "owner/repo" },
      runId: 501,
    });
  });

  it.each([
    ["GITHUB_API_URL", "http://api.github.com"],
    ["GITHUB_API_URL", "https://api.github.com/?q=$(id)"],
    ["GITHUB_SERVER_URL", "javascript:alert(1)"],
    ["GITHUB_TOKEN", "two words"],
    ["GITHUB_REPOSITORY", "owner/repo/../other"],
    ["GITHUB_REPOSITORY", "owner/repo name"],
    ["RUN_ID", "501; rm -rf /"],
    ["RUN_ID", undefined],
  ])("refuses %s=%s", (name, value) => {
    expect(() => readConfig({ ...ENV, [name]: value })).toThrow(`${name} is missing or malformed`);
  });
});

interface Call {
  url: string;
  init?: RequestInit;
}

/** A fetch that answers each call in turn and records what it was asked. */
function fakeFetch(responses: Response[]) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return next;
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("githubClient", () => {
  it("follows the artifact's redirect to storage without sending the token there", async () => {
    const storage = "https://storage.example/zip?sig=abc";
    const { fetcher, calls } = fakeFetch([
      new Response(null, { status: 302, headers: { location: storage } }),
      new Response("zip bytes"),
    ]);
    const github = githubClient("https://api.github.com", "ghs_token", fetcher);
    const zip = await github.download("/repos/owner/repo/actions/artifacts/9/zip");
    expect(zip.toString()).toBe("zip bytes");
    expect(calls[0]?.url).toBe("https://api.github.com/repos/owner/repo/actions/artifacts/9/zip");
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(calls[0]?.init?.headers).toMatchObject({ authorization: "Bearer ghs_token" });
    expect(calls[1]).toEqual({ url: storage, init: undefined });
  });

  it("fails on an error status, and on a download with no location", async () => {
    const { fetcher } = fakeFetch([new Response("{}", { status: 404 }), new Response(null)]);
    const github = githubClient("https://api.github.com", "ghs_token", fetcher);
    await expect(github.get("/repos/owner/repo/actions/runs/1")).rejects.toThrow(
      "GET /repos/owner/repo/actions/runs/1: HTTP 404",
    );
    await expect(github.download("/zip")).rejects.toThrow("GET /zip: no download location");
  });
});
