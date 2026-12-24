// The drafts Alfred made of what agents reported (engine/src/problems), as the window shows them with
// what the calls saved: which are open, and what the user pressed.
// The engine keeps the drafts themselves; each read of it, a second apart, is what shows.
import type { AgentDraft, AgentDrafts } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { byTestId } from "./core-focus.ts";
import { whyNot } from "./core-state.ts";
import { type DraftAction, type Handlers, IDS, type ReportedView } from "./view.ts";

/** How long a draft that just changed takes no yes: a press then was meant for the words before. */
const UNREAD_MS = 1_000;

const UNREAD = "It just changed. Read it, then press again.";

/** What the user has going on with one draft. */
interface Mine {
  open: boolean;
  /** They pressed Drop it, and are asked whether they mean it. */
  dropping: boolean;
  busy: boolean;
  problem: string | null;
}

export interface ProblemsDeps {
  bridge: Pick<IstackBridge, "drafts" | "draftFile" | "draftDrop" | "draftRetry" | "draftSeen">;
  changed(): void;
  /** Moves focus to what the selector finds, now or once it is drawn. */
  focus(selector: string): void;
  now?(): number;
}

type Button = ReportedView["buttons"][number];
const button = (action: DraftAction, label: string, main = false): Button => ({
  ...{ action, label, main },
});

const DROP = button("drop", "Drop it");
const DROPPING = [button("drop", "Drop it for good", true), button("leave", "Keep it")];

function buttonsOf({ state, changes }: AgentDraft, { dropping }: Mine): Button[] {
  if (state === "filing" || state === "filed") return [];
  if (state === "known") return [button("seen", "Got it", true)];
  if (dropping) return DROPPING;
  if (state === "raw") return [button("retry", "Have Alfred try again", true), DROP];
  if (state !== "ready") return [DROP];
  const yes = changes === null ? "File it" : "File it and start";
  return [button("file", yes, true), DROP];
}

function kindOf({ changes, body, from, state }: AgentDraft): string {
  const by = `from the agent on #${from.number}`;
  if (state === "known") return `A ticket covers it already, ${by}`;
  if (changes === null) return body === null ? `No draft yet, ${by}` : `A new ticket, ${by}`;
  const why = "its agent says it can't be done as it is";
  return body === null ? `#${changes}: ${why}` : `Corrects #${changes}: ${why}`;
}

/** Whether it still waits for something; one that was filed only says so for a while. */
const waits = ({ state }: AgentDraft) => state !== "filed";

export function problemsPart({ bridge, changed, focus, now = Date.now }: ProblemsDeps) {
  let read: AgentDrafts = { drafts: [] };
  const mine = new Map<string, Mine>();
  /** When a draft the user had on show became another. */
  const moved = new Map<string, number>();

  const of = (id: string): Mine =>
    mine.get(id) ?? { open: false, dropping: false, busy: false, problem: null };
  const set = (id: string, more: Partial<Mine>): void => {
    mine.set(id, { ...of(id), ...more });
    changed();
  };
  const find = (id: string) => read.drafts.find((one) => one.id === id);

  function shown(draft: AgentDraft, ticketOf: (number: number) => string | null): ReportedView {
    const { id, title, from, note, what, facts, body, said, also, state } = draft;
    const { open, busy, problem } = of(id);
    return {
      ...{ id, title, kind: kindOf(draft), note, what, facts, body, open },
      from: { number: `#${from.number}`, ticket: ticketOf(from.number) },
      said: [{ number: from.number, said }, ...also].map((one) => ({
        ...{ who: `The agent on #${one.number}, in its own words`, text: one.said },
      })),
      buttons: buttonsOf(draft, of(id)),
      ...{ busy: busy || state === "filing", problem },
    };
  }

  /** All there is to show, `ticketOf` being the board's own name for a ticket it has. */
  function view(ticketOf: (number: number) => string | null) {
    return {
      reported: read.drafts.map((one) => shown(one, ticketOf)),
      /** Which wait, and since when. */
      waiting: read.drafts.filter(waits).map(({ id, at }) => ({ id, at })),
    };
  }

  /** What a ticket's page says of the drafts its agent's report led to; null for none. */
  function on(number: number): string | null {
    const all = read.drafts.filter((one) => waits(one) && one.from.number === number);
    if (!all.length) return null;
    if (all.some(({ changes, state }) => changes !== null && state === "ready"))
      return "See Alfred's corrected ticket";
    return `See ${all.length === 1 ? "the problem" : `the ${all.length} problems`} its agent reported`;
  }

  let reads = 0;
  function keep(answer: AgentDrafts): void {
    if (JSON.stringify(answer) === JSON.stringify(read)) return;
    for (const one of answer.drafts) {
      const was = find(one.id);
      if (was?.version && was.version !== one.version) moved.set(one.id, now());
    }
    read = answer;
    changed();
  }

  async function poll(): Promise<void> {
    const mineToRead = ++reads;
    // Unanswered, what was read before stays, and the window's status says that the engine is gone.
    try {
      const answer = await bridge.drafts();
      if (mineToRead === reads) keep(answer);
    } catch {}
  }

  /** Has the engine do what the user pressed. */
  async function ask(id: string, act: () => Promise<AgentDrafts>) {
    if (of(id).busy) return;
    set(id, { busy: true, problem: null });
    try {
      const answer = await act();
      reads++; // a read under way is older than this
      mine.set(id, { ...of(id), dropping: false, busy: false });
      keep(answer);
      changed();
    } catch (error) {
      set(id, { busy: false, dropping: false, problem: `Not done: ${whyNot(error)}` });
    }
  }

  const does: Record<DraftAction, (draft: AgentDraft) => unknown> = {
    file({ id, version }) {
      if (now() - (moved.get(id) ?? 0) < UNREAD_MS) return set(id, { problem: UNREAD });
      return version && ask(id, () => bridge.draftFile({ id, version }));
    },
    leave: ({ id }) => set(id, { dropping: false, problem: null }),
    drop: ({ id }) =>
      of(id).dropping
        ? ask(id, () => bridge.draftDrop({ id }))
        : set(id, { dropping: true, problem: null }),
    retry: ({ id }) => ask(id, () => bridge.draftRetry({ id })),
    seen: ({ id }) => ask(id, () => bridge.draftSeen({ id })),
  };

  const handlers = {
    openDraft: ({ id }) => set(id, { open: !of(id).open, dropping: false }),
    draft: ({ id, action }) => {
      const draft = find(id);
      return draft && does[action](draft);
    },
    showDrafts({ number }) {
      const first = read.drafts.find((one) => waits(one) && one.from.number === number);
      if (!first) return;
      set(first.id, { open: true });
      focus(byTestId(IDS.reportedFold, `[data-id="${first.id}"]`));
    },
  } satisfies Handlers;

  return { view, on, poll, handlers };
}

export type ProblemsPart = ReturnType<typeof problemsPart>;
