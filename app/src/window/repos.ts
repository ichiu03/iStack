// The window over all the repos iStack works on. Each has a core of its own (core.ts), whose bridge asks about
// that repo and no other, so a press belongs to the repo its button was drawn for and a late answer lands
// there, whatever is on show by then. Here: which one is on show, the list in the header that picks it, and
// what waits in the others. See docs/architecture.md, "More than one repo".
import type { ReposView } from "../../../engine/src/api.ts";
import type { IstackBridge, IstackWindow } from "../bridge.ts";
import { OWN, type Which } from "../which.ts";
import { type Core, startCore } from "./core.ts";
import { byTestId } from "./core-focus.ts";
import { type AlfredThere, alfredThere, sameName, withRepos } from "./core-repos.ts";
import { type Frame, page } from "./frame.ts";
import { holdClicks } from "./second-click.ts";
import { IDS, type Intent, type View } from "./view.ts";

/** How often it asks what waits in the repos that aren't on show. */
const LOOK_MS = 2_000;
/** How often it asks whether there is another repo, while there is none. */
const ALONE_MS = 15_000;

const NAME = byTestId(IDS.repo);
const SHOWN_ROW = byTestId(IDS.repoPick, '[aria-current="true"]');
const LIST = byTestId(IDS.repoList);

/** Starts the window on the repo that was on show when it last closed. */
export async function startWindow(root: Element, bridge: IstackWindow): Promise<void> {
  const cores = new Map<Which, Core>();
  const all = page(root);
  const holdPage = holdClicks(root, [NAME, LIST].join());
  let shown: Which = (await bridge.shownRepo().catch(() => "")) || OWN;
  let read: ReposView = { repos: [], problem: null };
  let alfred = new Map<string, AlfredThere>();
  let open = false;

  const ownName = () => read.repos.find((one) => one.own)?.repo ?? "";
  const nameOf = (which: Which) => (which === OWN ? ownName() : which);
  const bridgeOf = (which: Which): IstackBridge => (which === OWN ? bridge : bridge.of(which));

  const draw = () => cores.get(shown)?.draw();

  function setOpen(now: boolean): void {
    open = now;
    draw();
    all.focus.to(now ? SHOWN_ROW : NAME);
  }

  function frameOf(which: Which): Frame {
    return {
      ...{ ...all, which, redraw: draw },
      shown: () => shown === which,
      saved: () => cores.get(shown)?.readSwitches(),
      around: (view: View) => withRepos(view, { read, shown: nameOf(shown), alfred, open }),
      act,
      escape() {
        const was = open;
        if (was) setOpen(false);
        return was;
      },
      refused(why) {
        if (which !== OWN && shown === which) fallBack(which, why).catch(() => {});
      },
    };
  }

  function start(which: Which): Core {
    const core = cores.get(which) ?? startCore(root, bridgeOf(which), frameOf(which));
    cores.set(which, core);
    return core;
  }

  /** Has `which` on show from now on, as the user left it or for the first time; `byItself` when they didn't ask. */
  function show(which: Which, byItself = false): void {
    shown = which;
    open = false;
    start(which).came(byItself);
    look().catch(() => {});
  }

  /**
   * The engine doesn't take that repo: iStack's own shows, and says why. What the user picked stays kept.
   * They may be in the middle of a word or a press for that repo, so neither goes on in this one.
   */
  async function fallBack(from: Which, why: string): Promise<void> {
    all.focus.drop();
    holdPage();
    show(OWN, true);
    // An engine that can't read the settings doesn't know that repo at all; this says what is wrong with them.
    const now = await bridge.repos().catch(() => read);
    start(OWN).tell(`${from} isn't on show, because ${now.problem ?? why}.`);
  }

  function pick(repo: string): void {
    const which = sameName(repo, ownName()) ? OWN : repo;
    if (which !== shown) show(which);
    // Also for the one on show: the window may have come to it by itself.
    bridge.keepShownRepo(which === OWN ? "" : which).catch(() => {});
    setOpen(false);
  }

  function act(intent: Intent): boolean {
    if (intent.do === "listRepos") setOpen(!open);
    else if (intent.do === "showRepo") pick(intent.repo);
    else {
      if (intent.do === "openRepo" && open) setOpen(false);
      return false;
    }
    return true;
  }

  let looks = 0;
  /** Reads what waits in each repo, and what Alfred is at in those that aren't on show. */
  async function look(): Promise<void> {
    const mine = ++looks;
    const now = await bridge.repos();
    const rest = now.repos.filter((one) => one.on && !sameName(one.repo, nameOf(shown)));
    const there = await Promise.all(
      rest.map(async ({ repo, own }) => {
        // The engine may refuse one, as when its settings can't be read: what it said of the rest still counts.
        const state = await bridgeOf(own ? OWN : repo)
          .alfred()
          .catch(() => null);
        return [repo, state && alfredThere(state.phase)] as const;
      }),
    );
    if (mine !== looks) return; // a later look is on its way
    const was = JSON.stringify([read, ...alfred]);
    read = now;
    alfred = new Map(there);
    if (was !== JSON.stringify([read, ...alfred])) draw();
  }

  async function keepLooking(): Promise<void> {
    await look().catch(() => {}); // unanswered, what was read stays, and the window's status says so
    const alone = read.repos.length > 0 && read.repos.every((one) => one.own || !one.on);
    setTimeout(keepLooking, alone ? ALONE_MS : LOOK_MS);
  }

  /** The user turned to something else than the open list: it goes, and the keyboard stays there. */
  function leaveList({ target }: Event): void {
    if (!open || (target as Element).closest([NAME, LIST].join())) return;
    open = false;
    draw();
  }

  for (const by of ["pointerdown", "focusin"]) document.addEventListener(by, leaveList);
  start(OWN); // on show or not: the window has GitHub checked for it
  start(shown);
  keepLooking();
}
