// Which repo something in the app is about. The window asks the engine nothing without saying it: its bridge
// is made for one repo (preload.cts), main hands each request on with that repo's address (`aboutRepo`), and
// what a repo's answers let the window open is kept by it (reach.ts).

/** iStack's own repo, whatever its name: the engine takes a request that names no repo as about that one. */
export const OWN = "own";

/** `OWN`, or another repo as "owner/name". */
export type Which = string;

/** A repo's name, "owner/name", with nothing in it that could lead out of a folder or an address. */
export const REPO = /^[A-Za-z0-9][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** What the window says a request is about; throws for what is no repo's name. */
export function whichOf(said: unknown): Which {
  if (typeof said === "string" && (said === OWN || REPO.test(said))) return said;
  throw new Error("a request must say which repo it is about");
}

/** Where the engine at `url` answers for that repo: every address made from it says so (engine-client.ts). */
export function aboutRepo(url: string, which: Which): string {
  return which === OWN ? url : `${url}/?repo=${encodeURIComponent(which)}`;
}
