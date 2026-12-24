# Rough versions (4.7)

What is proven without a call, and what only a real one can show. How it works:
`docs/architecture.md`, "Rough versions".

## Pictures
From `e2e/rough.spec.ts`, the real app and engine with a pretend `claude`:
- `midnight-rough-made.png`: one made after the script that asked for it had ended.
- `kitchen-rough-ticket.png`: the ticket that names it, with its button.
- `midnight-rough-missed.png`: "What you missed" telling of one that the engine's end had cut off.

## What the sandbox lets it do
`node docs/proof/rough-versions/probe.ts` has the engine run the real Claude Code (2.1.358) in its real
sandbox, on Linux, with a script in the place of the model: no login and no spend. On 2026-12-24:

| Tried from inside | Came of it |
| --- | --- |
| Read the copy of the repo, write its own folder | done |
| Write the repo's copy or the engine's files, by a script | refused, `EROFS` |
| Write the repo's copy with the Write tool | refused |
| Write to the home folder | gone with the sandbox: nothing on the machine |
| List the home folder | empty but for that file |
| Read a file outside its folders with the Read tool | refused |
| A server on this machine, by `fetch` | refused, and none arrived |
| The npm registry and GitHub, by `fetch` | refused by the sandbox |
| `curl` | denied |
| The web tools | not there |
| Claude's login in a script's environment | not there |

The page itself is tried in `e2e/rough.spec.ts`: images, styles, scripts, frames, forms, `fetch`, a beacon, a
socket, a new window, another app's address, and going elsewhere by a script or a meta refresh, against a
server that counts. None arrived.

## Not proven here
- A real call. Nothing in this depends on the call's session: `rough.sh` leaves a file and ends, and the
  engine does the rest. What is open is only whether Alfred reaches for it at the right moment and says it well.
- On a Mac: the sandbox there is another one (`sandbox-exec`), and a real sleep. The tests move the clock.

## A two-minute call that shows it
With iStack open, on the branch that has this:
1. In a terminal in the repo run `claude`, then `/alfred`. Start voice and say "voice on" if it is off.
2. Say: "I want the ticket list easier to scan, but I can't tell from words whether wide rows or cards are
   better." When he offers a rough version, say yes. He should say it is being made and go on.
3. In iStack the card at the call shows it "Alfred is making it, and goes on after a call". Hang up now, and
   close that terminal.
4. Leave it. Within 15 minutes the card says "done", with what it showed. Nothing opens by itself. Press
   **Open it**: the page is in your browser, with a switch between the ways.
5. Open "What you missed": it is under "Made to settle a question". Make a new one: it isn't there again.
6. Start `/alfred` again. He should ask you the question it was made for. Answer, say yes to the ticket, and
   look at the ticket on GitHub: its Why names `rough-…` and what it showed, and nothing of your own words.

To see a sleep: after step 3 close the Mac's lid for two minutes. The card then says that the Mac slept
and that he starts it again, or it is simply done.
