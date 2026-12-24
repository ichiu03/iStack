---
name: verify-istack
description: "Runs the real iStack window on a pretend GitHub and a pretend Claude, uses it the way a person does, tries to break it, and keeps pictures and a result page as evidence. Use to prove a change to the app or its engine in the real app, for a QA pass over a ticket's done criteria, or to look at any screen. It never touches the user's own iStack."
---

# Verify iStack

Made by following, and adapting text from, Lauren Tan's `create-verification-skill` (MIT, `LICENSE`
beside this file):
https://github.com/cursor/plugins/tree/main/harness/pstack/claude-code/skills/create-verification-skill

**What a user touches:** one Electron window, with a local engine behind it. Both here are the real
ones, from this checkout. Only GitHub (`gh`) and `claude` are pretend, because those are outside
systems that cost money or that others can see.

**Runs are apart.** Each has its own port, temp folder and evidence folder, so several can be open at
once. The scripts refuse the user's `~/.istack` and port 47474. Never use this skill's verbs, or any
other way, on a window it didn't open.

Run every command from the repo's root. `V` stands for `.claude/skills/verify-istack`, and `<run>`
for the name `launch.ts` prints.

## Proof in one command
For one change, and in any run of an iStack ticket: this opens the window, does the steps in a file,
films them and closes it, all in one command. (An agent's sandbox on a GitHub machine ends every program
of a command with it, so a window can't stay open there between two.) It builds first when the code is
newer than the build. No window ever shows.

```sh
node V/prove.ts <name> "<steps file>" [arcade|kitchen|midnight]
node V/prove.ts <name> --run "<program>" ["<word>" …]
```

The steps are the verbs under Drive, one a line, stopping at the first that fails:

```
click card:901
click ticket-action:approve
see group:working/card:901
shot approved
```

- For what the verbs don't do (a drag, a measured style), the steps file can be a Playwright script instead: one that
  ends in `.mjs` or `.ts`, with a default function given `page`, `shot` and `step`, as in `engine/src/prove/README.md`.
- `--run` is for a change with nothing on screen: it keeps what the command printed and how it ended.
- `--at <commit>`, right after the name, does the same on the files of an earlier commit: how a bug is shown
  on the old version, and then, by the same steps without it, gone from the new one. A script for `--run`
  runs in that version's folder, so give its whole path. That version has no file that is new since: keep a new
  test (`node --test "<file>"`) or script outside the clone, as in the outbox, and have it load what it tests from
  the folder it runs in (`process.cwd()`).
- Quote every path: it may hold a space. A program, test file or module that isn't there shows no bug, and
  the proof says so.
- Each proof is a folder of its name in `$EVIDENCE` (`.verify/evidence` without it): `video.webm`, a picture
  for each `shot` and of a step that failed (`failed.png`), or `output.txt`, and `proof.json` with every step and what came of it. A name is
  used once. It exits 0 only when every step worked.
- End with a check of what came of it, and look at every picture yourself.

## Launch
1. Build: `node_modules/.bin/tsc -p tsconfig.build.json`. A build older than the code is refused.
2. Open: `node V/launch.ts [arcade|kitchen|midnight]` (midnight if you don't say).

It prints the run's name, its evidence folder and `ready` after about 7 seconds: the window is open,
the engine is up and the sample tickets are on show. On a Mac the window is never on
the user's screen; `shot` shows it to you. A run nobody uses for an hour closes itself. If it
doesn't open, it prints why and the cleanup command to run.

The samples are in [features/README.md](features/README.md).

## Doctor
`node V/doctor.ts <run>` only reads. It checks that the window answers, that the engine on the port
is this run's and this checkout's build, that nothing of `~/.istack` is open, and that `gh` and
`claude` are the pretend ones. Run it after launch, and first whenever anything looks off. If a line
says `BAD`, don't drive: clean up and launch again.

## Drive
One command: `node V/drive.ts <run> click card:901`. Several, one a line, stopping at the first that
fails:

```sh
node V/drive.ts <run> <<'EOF'
click card:901
click ticket-action:approve
see group:working/card:901
shot approved
EOF
```

A **target** is a test id from `IDS` in `app/src/window/view.ts`, the same in every look. Add a value
to pick one (`card:901`, `ticket-action:approve`, `settings-look:kitchen`), `/` for one inside another
(`group:working/card:901`) and `@2` for the second of several (`alfred-choice@2`).

| Verb | What it does |
| --- | --- |
| `click`, `dblclick <target>` | A real mouse click. Fails if a person couldn't click it. |
| `type <target> "words"` | Clicks it, then types key by key. |
| `long <target> <n>` | Pastes n characters. |
| `press <key>` | A key where the focus is: `Enter`, `Tab`, `Escape`, `Space`, `a`. Says where focus is after. |
| `see <target> [words]` | Waits up to 30 s until it shows, with those words. |
| `gone <target>` | Waits until it isn't on show. |
| `attr <target> <name> [value]` | Reads an attribute; with a value, waits for it. |
| `text`, `count`, `disabled <target>` | What it says now, how many there are, whether it can be pressed. |
| `focus` | What has the keyboard. |
| `size <w> <h>`, `fits` | Sets the window's size (1100 720 is the smallest); says what doesn't fit. |
| `shot <name>` | A picture, and what a screen reader is told (`<name>.aria.txt`), in the evidence folder. |
| `restart` | Stops the engine and app, and opens them again. |
| `quit`, `open` | Quits as Cmd+Q does, the engine still running; opens it again. |
| `stop-engine` | The engine goes away under the open window. |
| `finish` | Lets the held run of #901 end. |

To check what really happened, not only what the window says: `board` (the tickets as the engine has
them), `github` (the issues on the pretend GitHub), `settings` (the settings file), `links` (what
would have opened in the browser) and `errors` (what broke inside the window).

[features/](features/README.md) has a recipe for each feature. Read the one you need first.

## Evidence
Everything goes in `.verify/<run>/`, which git ignores: pictures, `actions.jsonl` (every command and
what came of it) and `results.html`, the page for the user. What counts as proof:
- Use the path a person uses: clicks and keys, never the engine's routes or the database.
- Show the action and what came of it, not only the last screen.
- Check the side effect too: `github`, `board`, `settings` or `links`.
- Look at every picture yourself (the Read tool). A picture nobody looked at proves nothing.

## A QA pass
1. Take the ticket's done criteria, word for word:
   `node V/result.ts <run> criteria "The first criterion" "The second"`. Each starts as "Not checked".
2. For each one, drive the real path, take a picture and look at it.
3. Then try the ways a person would break it. Do the ones that make sense, and write down what
   happened:

   | Way | How |
   | --- | --- |
   | double click | `dblclick` the main button. Did it happen once? |
   | wrong order | Press the next step first, or go back, or press twice while it works. |
   | empty | Send or save with nothing in the field, then with only spaces. |
   | very long | `long <field> 6000`, then `fits`. |
   | restart | `restart` in the middle. Is everything still there? |
   | smallest window | `size 1100 720`, then `fits` and `shot`. |
   | keyboard only | `press Tab`, `Enter`, `Space`, `Escape`; no clicks. Can you see where you are? |

4. Record it:
   `node V/result.ts <run> C1 pass --picture approved --note "What you saw" --tried "double click: approved once"`.
   The state is `pass`, `fail` or `unchecked`. `--picture` and `--tried` can be repeated.
5. Give the user `results.html`. It needs no network: the pictures are inside it.

Never claim what wasn't run. The script refuses a pass without a picture taken after the window was
used, and a "tried" the log doesn't show. The rest is up to you: when you couldn't check something, say
`unchecked` and why. A way that wasn't tried shows as "not tried", and that is fine. When something
is broken, record `fail` with the steps, and go on with the next criterion. Don't fix it in the same
pass, and never change a recipe so that it passes.

## Cleanup
`node V/cleanup.ts <run>` closes that run's window, engine and pretend agents, and removes its temp
folder. It stops only what the run started. It ends by saying `processes left  none` and naming the
evidence folder, which stays. Always run it, after a failure too.

## Helpers
All run with `node` directly.

| Script | Use |
| --- | --- |
| `prove.ts <name> …` | Proof in one command. |
| `launch.ts [look]` | Opens a run. |
| `doctor.ts <run>` | Is it worth driving? |
| `drive.ts <run> [verb words]` | Uses the window. |
| `result.ts <run> criteria "…"`, `result.ts <run> C1 <state> --note "…"` | Makes the result page. |
| `cleanup.ts <run>` | Closes it. |

The others are parts of these: `host.ts` (holds the window open), `window.ts` (the verbs), `video.ts`
and `video-window.mjs` (the window that makes the video), `world.ts`
(the samples), `gh-shim.ts` and `claude-shim.ts` (the pretend `gh` and `claude`), `run-files.ts` and
`control.ts`. What `prove.ts` shares with other repos' web apps is in `engine/src/prove/`.

When a screen changes, change its feature file in the same pull request.
