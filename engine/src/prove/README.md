# Show that a web app works

For a repo without a tool of its own that opens its app. One command copies the app, starts it, opens it in a
real browser (Playwright's headless Chromium), does your steps, films them and closes all of it. No window shows,
and you install nothing: iStack brings Playwright and the browser.

```sh
node "<this folder>/prove.ts" <name> [--at <commit>] "<steps file>"
node "<this folder>/prove.ts" <name> [--at <commit>] --run "<program>" ["<word>" …]
```

Run it from the app's folder, or name that first: `--dir "<folder>"`. A name is small letters, numbers and
dashes, and is used once. It exits 0 only when every step
worked, 125 when the app never came up, and 126 when nothing was shown either way. Give the command a timeout of
10 minutes: a first start can be slow.

## Steps, the short way

A file that ends in `.txt`, one step a line, stopping at the first that fails. "Quotes" keep words together:

```
type "label:New item" Milk
click button:Add
see status "1 in the list"
shot added
```

| Step                    | What it does                                                     |
| ----------------------- | ---------------------------------------------------------------- |
| `go /path`              | Opens a page of the app. It starts on `/`.                       |
| `see <target> [words]`  | Waits up to 30 s until it shows, with those words.               |
| `gone <target>`         | Waits until it isn't on show.                                    |
| `click <target>`        | A real mouse click. Fails if a person couldn't click it.         |
| `type <target> "words"` | Clicks it, then types key by key.                                |
| `press <key>`           | `Enter`, `Tab`, `Escape`, `Control+a`.                           |
| `shot <name>`           | A picture, and what a screen reader is told (`<name>.aria.txt`). |

A **target** is what a person finds it by: a role and its name (`button:Save`, `heading`, `"link:All notes"`),
`label:Email`, `text:Saved`, `testid:total` or `css:#total`. `@2` at its end is the second of several. A
quoted target is quoted whole: `"button:Save it"`.

## Steps, as a Playwright script

For anything else (a drag, a dialog, an upload, a second tab, a measured style): a file that ends in `.mjs` or
`.ts`, with a default function that is given Playwright's `page`. It is filmed the same way, second tabs too.

```js
import assert from "node:assert/strict";
export default async ({ page, shot, step }) => {
  await step("drag Milk to Done", () =>
    page.getByText("Milk").dragTo(page.getByRole("list", { name: "Done" })),
  );
  await shot("moved");
  const colour = await page.getByText("Milk").evaluate((one) => getComputedStyle(one).color);
  assert.equal(colour, "rgb(0, 128, 0)");
};
```

- `step("words", work)` puts those words under the film and in the proof. `shot("name", tab)` pictures another tab.
- All steps together have three and a half minutes, the app's start included.
- It fails when it throws, so check what came of it, with `assert` or a locator's `waitFor`.
- It imports Node's own modules only: it doesn't run from your repo's folder.
- It runs behind the same lock as the app, and reaches no more than the app does.

## What is kept

A folder of its name in `$EVIDENCE`: `video.webm`, each picture, `failed.png` where it stopped, and `proof.json`
with every step and what came of it. A script and the app could write their own `proof.json`, so to iStack it is your word:
a fresh agent runs the change again before it merges, and that run is what counts.

- `--at <commit>` does the same on the files of an earlier commit: a bug shown on the old version, then, by the
  same steps, gone from the new one. Keep the steps file outside the repo.
- `--run` is for a change with nothing on screen: it keeps what the command printed and how it ended.
- **Inconclusive** in the answer (and exit code 126) means nothing was shown either way, as when there is no browser. Say so in the
  PR, beside the criterion, with the reason. It is no failure of the change.

## The app

It is started with its `dev` script, else `start`, in a copy of the repo with its packages, on the port it is
given as `PORT`. An app that needs another script says so in `package.json`: `"istack": { "script": "preview" }`.

**Vite** doesn't read `PORT`, so an ordinary Vite app doesn't come up at first. Have its `vite.config` read it. That
also lets several runs open the app at once, each on a port of its own:

```ts
server: { port: Number(process.env.PORT) || 5173, strictPort: true },
```

An app that needs data to show, or an account to sign in with, names a script that makes made-up ones. It is run in
the copy before the app is started, with the same environment, and by the user's "Try it" too, whose page shows
the last it prints: the made-up account's name and password, say.

```json
"istack": { "seed": "seed" }
```

Only where an app's port can't be changed, name the one it always uses. Then one run at a time can open it:

```json
"istack": { "port": 5173 }
```

When it doesn't come up, the proof has the last it printed (`output.txt`). What the app and its page can't have:

- the network, but for this app's own port, so nothing from a CDN and no real API;
- a login or a secret: it gets none, so give it made-up sample data;
- on a Mac, a second port, so no second server and no database that listens on one.
