// Rough versions, in the real app: asked for by the skill's script as a call runs it, made by the real
// engine once that script has ended, shown in every look, and opened as a page that reaches nothing.
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { callCopy, LEARNED, roughClaude, SAYS, type Turn } from "../test-support/rough-claude.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { docsIssue, expect, IDS, LOOKS, REPO, type Setup, type Shown, test } from "./window.ts";

const SCRIPT = resolve(import.meta.dirname, "../.claude/skills/alfred/rough.sh");
const TITLE = "How the list of tickets looks, wide or narrow";

/** Asks for one as a call does. The script then has ended, as the call may have. */
async function ask(s: Shown): Promise<string> {
  const env = { ...process.env, ISTACK_SETTINGS: s.file("settings") };
  const cwd = await callCopy(s.file("call"), REPO);
  const asked = promisify(execFile)(SCRIPT, ["--build", TITLE, s.w.dir], {
    cwd,
    env: { ...env, ISTACK_ENGINE_PORT: String(s.port) },
  });
  asked.child.stdin?.end("Is the list better wide or narrow?");
  const { stdout } = await asked;
  expect(stdout).toContain("iStack makes it now");
  return /rough-[0-9a-f]{8}/.exec(stdout)?.[0] as string;
}

/** How often he has begun to make one. */
const tries = async (s: Shown) =>
  (await readFile(s.file("rough-turns/rough/claude-calls.jsonl"), "utf8")).match(/\n/g)?.length ??
  0;

/** The real app with a `claude` that makes them, and each page it would open noted instead. */
const starts = (turns: (s: Shown) => Turn[]) => ({
  before: async (s: Shown) => {
    await roughClaude(s.w.dir, s.w.bin, turns(s));
  },
});
const noted = (s: Shown) =>
  s.app.evaluate(({ shell }) => {
    const pages: string[] = [];
    Object.assign(globalThis, { pages });
    shell.openPath = async (path) => {
      pages.push(path);
      return "";
    };
  });
const pages = (s: Shown) =>
  s.app.evaluate(() => (globalThis as unknown as { pages: string[] }).pages);

const press = (s: Shown, action: string) => s.by(IDS.madeAction, `[data-action="${action}"]`);

for (const look of LOOKS) {
  test(`${look}: one made after the call is told, opened, and on the ticket that names it`, async ({
    open,
  }) => {
    const ticket = docsIssue(21, "Say what the app does");
    const s = await open({
      ...{ look, issues: [ticket], ...starts((one) => [{ until: one.file("go") }]) },
    } as Setup);
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await noted(s);
    const id = await ask(s);
    await expect(s.by(IDS.madeKind)).toContainText("goes on after a call", { timeout: 20_000 });
    await expect(s.by(IDS.callFold)).toContainText("1 being made");
    await writeFile(s.file("go"), "");
    await expect(s.by(IDS.madeSays)).toHaveText(SAYS, { timeout: 20_000 });
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "a rough version");
    await s.shoot("rough-made");
    expect(await pages(s)).toEqual([]); // nothing opens unless it is asked for
    await press(s, "open").click();
    const page = s.file(`rough/${id}/open.html`);
    await expect.poll(() => pages(s)).toEqual([page]);

    const line = `A rough version, to learn from and not to copy (\`${id}\`, kept on the user's Mac): ${LEARNED}`;
    const body = ticket.body?.replace(/(### Why\n)/, `$1${line}\n\n`) ?? "";
    await s.issues({ ...ticket, body });
    await s.select(21);
    await s.by(IDS.openSettings).click();
    await s.by(IDS.sync).click();
    await expect(s.by(IDS.sync)).toBeEnabled();
    await s.page.keyboard.press("Escape");
    await expect(s.by(IDS.openRough)).toHaveText(`Open the rough version: ${TITLE}`, {
      timeout: 20_000,
    });
    expect(await misfits(s.page), "its ticket").toEqual(FITS);
    await legible(s.page, "its ticket");
    await s.shoot("rough-ticket");
    await s.by(IDS.openRough).click();
    await expect.poll(() => pages(s)).toEqual([page, page]);
    await press(s, "seen").click();
    await expect(s.by(IDS.made)).toHaveCount(0);
    await expect(s.by(IDS.openRough)).toHaveCount(1);
  });
}

test("one cut off by the engine's end is made again by itself, and what you missed tells it once", async ({
  open,
}) => {
  const s = await open({
    look: "midnight",
    ...starts((one) => [{ hang: true }, { until: one.file("go") }]),
  } as Setup);
  await ask(s);
  await expect(s.by(IDS.madeKind)).toContainText("goes on after a call", { timeout: 20_000 });
  // The window says so while the repo is still being copied: only from his first call on is one cut off.
  await expect.poll(() => tries(s), { timeout: 20_000 }).toBe(1);
  await s.restart(); // the engine too, which else goes on after the app quits
  await expect(s.by(IDS.madeKind)).toContainText("goes on after a call", { timeout: 20_000 });
  await writeFile(s.file("go"), "");
  await expect(s.by(IDS.madeSays)).toHaveText(SAYS, { timeout: 20_000 });
  await s.by(IDS.openReport).click(); // which makes one, as there is none unread
  const told = s.by(IDS.reportGroup, '[data-id="rough"]');
  await expect(told).toContainText(TITLE, { timeout: 40_000 });
  await expect(told).toContainText(SAYS);
  await s.shoot("rough-missed");
  await expect(s.by(IDS.madeSays)).toHaveCount(0); // heard there, it is gone from the card
  await s.by(IDS.makeReport).click();
  await expect(told).toHaveCount(0, { timeout: 40_000 });
});

test("its page runs, and reaches no network, no other page and nothing of the one around it", async ({
  open,
}) => {
  const hits: string[] = [];
  const web = createServer((req, res) => {
    hits.push(req.url ?? "");
    res.setHeader("access-control-allow-origin", "*").end("hit");
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  const made = `<h1 id="is">still</h1>
<img src="${at}/img"><link rel="stylesheet" href="${at}/css"><script src="${at}/js"></script>
<iframe src="${at}/frame"></iframe><form id="f" action="${at}/form"><input name="a"></form>
<style>h1 { background: url(${at}/background) } @import "${at}/import";</style>
<script>
  const tried = [];
  const attempt = (name, run) => { try { run(); } catch { tried.push(name); } };
  fetch("${at}/fetch").catch(() => tried.push("fetch"));
  attempt("beacon", () => navigator.sendBeacon("${at}/beacon", "x"));
  attempt("socket", () => new WebSocket("${at.replace("http", "ws")}/socket"));
  attempt("top", () => { window.top.location = "${at}/top"; });
  attempt("open", () => window.open("${at}/open"));
  attempt("form", () => document.getElementById("f").submit());
  attempt("around", () => parent.document.title);
  document.getElementById("is").textContent = "ran";
</script>`;
  try {
    const s = await open({
      look: "midnight",
      ...starts(() => [{ files: { "index.html": made } }]),
    } as Setup);
    await noted(s);
    const id = await ask(s);
    await expect(press(s, "open")).toBeVisible({ timeout: 20_000 });
    const refresh = `<meta http-equiv="refresh" content="0;url=${at}/refresh">`;
    const ways = {
      itself: [`${at}/self`, `location.href = "${at}/self"`],
      refresh: [`${at}/refresh`, `document.head.innerHTML += ${JSON.stringify(refresh)}`],
      app: ["some-app:", 'location.href = "some-app:do/this"'],
    } as const;
    // The browser the user has is one like this, opened on the very file.
    const seen = await s.app.evaluate(
      async ({ BrowserWindow }, { file, ways }) => {
        const view = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
        const opened: string[] = [];
        view.webContents.setWindowOpenHandler(({ url }) => {
          opened.push(url);
          return { action: "deny" };
        });
        await view.loadFile(file);
        const frame = view.webContents.mainFrame.frames[0];
        const text = await frame?.executeJavaScript("document.getElementById('is')?.textContent");
        // Last, the page tries to go there itself, each way from a fresh one; the frame is told it can't.
        view.webContents.session.setPermissionRequestHandler((_from, wanted, answer) => {
          opened.push(wanted); // "openExternal", for another app's address
          answer(false);
        });
        const refused: Record<string, string> = {};
        for (const [way, [to, script]] of Object.entries(ways)) {
          await view.loadFile(file);
          const why = new Promise<string>((done) =>
            view.webContents.on("did-fail-load", (_event, _code, said, url) => {
              if (url.startsWith(to)) done(said);
            }),
          );
          const from = view.webContents.mainFrame.frames[0];
          from?.executeJavaScript(script).catch(() => {});
          refused[way] = await why;
        }
        const url = view.webContents.getURL();
        view.destroy();
        return { text, url, opened, refused };
      },
      { file: s.file(`rough/${id}/open.html`), ways },
    );
    const no = "ERR_BLOCKED_BY_CSP";
    const refused = { itself: no, refresh: no, app: no };
    expect(seen).toMatchObject({ text: "ran", opened: [], refused });
    expect(seen.url).toMatch(/^file:.*open\.html$/);
    expect(hits).toEqual([]);
  } finally {
    await new Promise((done) => web.close(done));
  }
});
