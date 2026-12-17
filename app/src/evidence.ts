// The evidence view: Layer 6's done check on one PR, as the engine works it out. Every piece of text
// goes in as text (never as HTML), and every link is one the engine built; the main process opens
// only those (evidence-links.ts).
import type { CriterionEvidence, EvidencePage, Gate, Proof } from "../../engine/src/api.ts";

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const form = byId("evidence-form") as HTMLFormElement;
const number = byId("evidence-pr") as HTMLInputElement;
const view = byId("evidence");

function make(tag: string, text = "", className = ""): HTMLElement {
  const made = document.createElement(tag);
  made.textContent = text;
  if (className) made.className = className;
  return made;
}

/** A link the engine built, or the text alone when it built none. */
function link(text: string, href: string | null): HTMLElement {
  if (!href) return make("span", text);
  const a = make("a", text) as HTMLAnchorElement;
  a.href = href;
  a.target = "_blank";
  return a;
}

function line(label: string, ...content: (HTMLElement | string)[]): HTMLElement {
  const p = make("p");
  p.append(make("strong", `${label}: `), ...content);
  return p;
}

function list(title: string, items: string[], testid: string): HTMLElement[] {
  if (items.length === 0) return [];
  const ul = make("ul");
  ul.dataset.testid = testid;
  ul.append(...items.map((item) => make("li", item)));
  return [make("h3", title), ul];
}

const gate = (label: string, { state, summary, link: href }: Gate) =>
  line(label, link(state, href), ` ${summary}`);

function proofItem(proof: Proof): HTMLElement {
  const li = make("li");
  li.append(
    `${proof.ok ? "ok" : "not ok"} ${proof.kind} `,
    link(proof.name, proof.link),
    `: ${proof.note}`,
  );
  return li;
}

function criterion(c: CriterionEvidence): HTMLElement {
  const li = make("li", "", "ticket");
  li.dataset.criterion = c.id;
  li.dataset.status = c.status;
  li.append(make("div", `${c.id} ${c.status}: ${c.text}`));
  if (c.check) li.append(make("p", `Check: ${c.check}`, "hint"));
  li.append(make("p", `Why: ${c.why}`, "hint"));
  if (c.claim) li.append(make("p", `The PR says: ${c.claim}`, "hint"));
  if (c.review) li.append(make("p", `Reviewer: ${c.review}`, "hint"));
  if (c.proof.length) {
    const proofs = make("ul");
    proofs.append(...c.proof.map(proofItem));
    li.append(proofs);
  }
  return li;
}

function result(page: EvidencePage): [string, string] {
  if (!page.done && page.gatesPass && page.verdict === null)
    return ["unreviewed", "Gates pass, not reviewed"];
  if (!page.done) return ["not-done", "Not done"];
  return page.flags.length ? ["flagged", "Done, flagged"] : ["done", "Done"];
}

function show(page: EvidencePage): void {
  const [state, text] = result(page);
  const verdict = page.verdict;
  const review = verdict
    ? `${verdict.verdict} by ${verdict.adapter} on ${verdict.reviewedHead.slice(0, 7)}${verdict.current ? "" : " (stale)"}, ${verdict.findings} findings. ${verdict.summary}`
    : "none yet";
  const heading = make("p", text, "result");
  heading.dataset.testid = "evidence-result";
  const criteria = make("ul", "", "tickets");
  criteria.dataset.testid = "evidence-criteria";
  criteria.append(...page.criteria.map(criterion));
  const changes = make("pre", page.testChanges || "None listed");
  changes.style.whiteSpace = "pre-wrap";
  view.replaceChildren(
    heading,
    line(
      "PR",
      link(`#${page.pr.number} ${page.pr.title}`, page.pr.link),
      ` at ${page.pr.head.slice(0, 7)}`,
    ),
    page.ticket
      ? line(
          "Ticket",
          link(`#${page.ticket.number} ${page.ticket.title}`, page.ticket.link),
          `. ${page.ticket.goal}`,
        )
      : line("Ticket", "none"),
    ...list("Why it isn't done", page.reasons, "evidence-reasons"),
    ...list("Flags", page.flags, "evidence-flags"),
    gate("CI", page.ci),
    gate("test-guard", page.guard),
    line("Proof comment", link(page.proofComment.state, page.proofComment.link)),
    line("Review", review),
    make("h3", "Done criteria"),
    criteria,
    make("h3", "Test changes"),
    changes,
  );
  view.dataset.state = state;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  view.dataset.state = "loading";
  view.textContent = "Checking…";
  try {
    show(await window.istack.evidence(Number(number.value)));
  } catch (error) {
    view.dataset.state = "error";
    view.textContent = `Couldn't check PR #${number.value}: ${(error as Error).message}`;
  }
});
