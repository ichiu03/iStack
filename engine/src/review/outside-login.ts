// Whether a login may be the outside reviewer: GitHub knows it, to the letter, and its review could count.
// See docs/architecture.md, "An outside reviewer".
import type { Gh } from "../gh.ts";
import { plain } from "./plain.ts";

/** A login as GitHub has them; an app's ends in `[bot]`. */
const LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}(?:\[bot\])?$/i;

/** The services by the names people have for them: someone else may go by those on GitHub. */
const KNOWN: Record<string, string> = {
  coderabbit: "coderabbitai[bot]",
  coderabbitai: "coderabbitai[bot]",
  greptile: "greptile-apps[bot]",
  greptileai: "greptile-apps[bot]",
  "greptile-apps": "greptile-apps[bot]",
  codex: "chatgpt-codex-connector[bot]",
  "chatgpt-codex-connector": "chatgpt-codex-connector[bot]",
};

/** Who every repository's workflows write as, a pull request's own among them. */
const ANY_WORKFLOW = "github-actions[bot]";

interface Account {
  login: string;
  type: string;
}

export type Named = { login: string } | { status: 400 | 502; error: string };

const refused = (error: string): Named => ({ status: 400, error });

/** The account by that login; null when GitHub knows none. */
async function account(gh: Gh, login: string): Promise<Account | null> {
  try {
    return JSON.parse(await gh(["api", `users/${encodeURIComponent(login)}`])) as Account;
  } catch (error) {
    const { message, stderr = "" } = error as Error & { stderr?: string };
    if (/HTTP 404/.test(`${message} ${stderr}`)) return null;
    throw error;
  }
}

/** Why an account GitHub knows can't be it, or null; `typed` is what it was asked for by. */
function unfit({ login, type }: Account, typed: string, own: string): string | null {
  // Some apps' accounts go by another name than their reviews do, which are looked for by the login kept.
  if (login.toLowerCase() !== typed.toLowerCase())
    return `GitHub answers with another login, ${plain(login, 60)}, so iStack can't tell which name its reviews carry.`;
  if (type === "Bot" && !login.endsWith("[bot]"))
    return `${login} is an app, and those write reviews by a login that ends in [bot].`;
  if (login.toLowerCase() === own.toLowerCase())
    return "That is you: GitHub lets nobody approve their own pull request.";
  if (login === ANY_WORKFLOW)
    return `Any workflow can write as ${ANY_WORKFLOW}, one a pull request brings along too, so its word can't count.`;
  if (type === "User" || type === "Bot") return null;
  return `${login} is an organization on GitHub, and those write no reviews. An app's login ends in [bot].`;
}

/** The login the user typed, as GitHub writes it, or why it can't be the outside reviewer; "" for nobody. */
export async function outsiderNamed(gh: Gh, typed: string): Promise<Named> {
  const login = typed.trim().replace(/^@/, "");
  if (!login) return { login: "" };
  if (!LOGIN.test(login)) return refused("That isn't a login on GitHub.");
  const known = KNOWN[login.toLowerCase()];
  if (known) return refused(`On GitHub that one goes by ${known}. Type that.`);
  try {
    const [found, own] = await Promise.all([
      account(gh, login),
      gh(["api", "user", "--jq", ".login"]),
    ]);
    if (!found) return refused(`GitHub knows nobody by the login ${login}.`);
    const why = unfit(found, login, own.trim());
    return why ? refused(why) : { login: found.login };
  } catch (error) {
    console.error("istack engine: asking GitHub for a login:", error);
    return {
      status: 502,
      error: "GitHub couldn't be asked whether it knows that login. Try again.",
    };
  }
}
