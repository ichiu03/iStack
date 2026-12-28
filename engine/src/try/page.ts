// The one page `try` opens: what changed with its pictures, at most three things to click, each done
// criterion with its proof, what isn't proven, and the one call that is the user's. It follows
// Lauren Tan's ketchup (.claude/skills/try-it/SKILL.md): plain words, pictures first, nothing
// claimed that wasn't checked, the call last.
//
// The pull request's text, its file names and the notes are untrusted. All of it goes through `text`,
// which escapes it; every address is built from the repo and numbers; and the page's own policy
// lets it run no script and load nothing, so its pictures are inside it.
import type { CriterionEvidence, EvidencePage, Gate } from "../api.ts";
import { NO_VERDICT } from "../review/done-check.ts";
import { plain } from "../review/plain.ts";
import { CHANGED, prose } from "../review/prose.ts";
import type { Notes } from "./notes.ts";
import type { Picture, Pictures } from "./pictures.ts";
import type { TryPull } from "./pull.ts";
import { ownSteps, PLAIN_STEPS, WEB_STEPS } from "./see.ts";
import { dataWords } from "./web-app.ts";

export interface PageFacts {
  pull: TryPull;
  /** The pull request's body, as written. */
  body: string;
  evidence: EvidencePage;
  notes: Notes;
  pictures: Pictures;
  /** For a web app in another repo: where it is open, null when only this page is made (OpenedWeb). */
  web?: { address: string | null; seeded: string | null };
}

const POLICY =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const STYLE = `
:root { color-scheme: light dark; --ink: light-dark(#1d1d1f, #f2f2f4); --soft: light-dark(#5c5c63, #a9a9b2);
  --page: light-dark(#fafafa, #161618); --card: light-dark(#fff, #202024); --line: light-dark(#dedee3, #37373d);
  --good: light-dark(#17693a, #7fd8a0); --open: light-dark(#8a4b00, #f0b765); --accent: light-dark(#2b50c8, #9db4ff); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--ink); font: 17px/1.5 -apple-system, system-ui, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 40px 24px 72px; }
h1 { font-size: 32px; line-height: 1.2; margin: 4px 0 12px; text-wrap: balance; }
h2 { font-size: 21px; margin: 44px 0 12px; }
p, ul, ol { margin: 0 0 12px; } li { margin: 0 0 8px; } a { color: var(--accent); }
p, li, h1, figcaption { overflow-wrap: anywhere; }
.soft, figcaption { color: var(--soft); font-size: 15px; }
figure { margin: 0; } img { display: block; width: 100%; border: 1px solid var(--line); border-radius: 10px; }
figcaption { margin-top: 6px; }
.more { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-top: 16px; }
.steps { list-style: none; padding: 0; counter-reset: step; }
.steps li { counter-increment: step; position: relative; padding: 14px 16px 14px 52px; margin-bottom: 10px;
  background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
.steps li::before { content: counter(step); position: absolute; left: 18px; font-size: 21px; font-weight: 700; color: var(--accent); }
.steps span, .proof span { display: block; color: var(--soft); }
.proof { list-style: none; padding: 0; } .proof li { padding: 12px 0; border-top: 1px solid var(--line); }
.mark { font-weight: 600; color: var(--open); } .mark.good { color: var(--good); }
.call { margin-top: 44px; padding: 20px 24px; background: var(--card); border: 2px solid var(--accent); border-radius: 12px; }
.call h2 { margin-top: 0; }
code { font-size: 14px; overflow-wrap: anywhere; }
`;

/** Untrusted text, safe anywhere in the page: no markup, no way out of an attribute. */
export const text = (value: string, max = 600): string =>
  plain(value, max).replace(/[&<>"'`]/g, (char) => `&#${char.charCodeAt(0)};`);

const paragraphs = (all: string[]) => all.map((one) => `<p>${text(one)}</p>`).join("\n");
const capital = (one: string) => one.charAt(0).toUpperCase() + one.slice(1);
const list = (all: string[]) =>
  `<ul>${all.map((one) => `<li>${text(capital(one))}</li>`).join("\n")}</ul>`;

/** "midnight-long-drafts.png" as "Long drafts": all a file name says of what it shows. */
function named(file: string): string {
  const name = (file.split("/").at(-1) ?? file).replace(/\.png$/i, "");
  return capital(name.replace(/^(?:arcade|kitchen|midnight)-/, "").replace(/[-_]+/g, " "));
}

function figure({ file, shows, png }: Picture): string {
  const caption = text(shows ?? named(file));
  return `<figure><img src="data:image/png;base64,${png.toString("base64")}" alt="${caption}"><figcaption>${caption}</figcaption></figure>`;
}

function pictureSection({ pictures, missing }: Pictures): string {
  const [first, ...rest] = pictures;
  if (!first) {
    return `<p><strong>No pictures.</strong> ${text(missing ?? "")} What changed on screen isn't shown here.</p>`;
  }
  const picked = pictures.some((one) => one.shows !== null);
  const source = picked
    ? "GitHub took these while testing this version, with sample data."
    : "GitHub took these while testing this version, with sample data. It takes the same set every time, so some may show parts that didn't change.";
  const more = rest.length ? `<div class="more">${rest.map(figure).join("\n")}</div>` : "";
  return `${figure(first)}\n${more}\n<p class="soft">${source}</p>`;
}

/** What the pull request says it changed, when the notes don't say. */
const ownChange = ({ notes, body }: PageFacts) =>
  notes.changed.length > 0 ? [] : prose(body, CHANGED).slice(0, 4);

function changedSection(facts: PageFacts): string {
  if (facts.notes.changed.length > 0) return paragraphs(facts.notes.changed);
  const own = ownChange(facts);
  return own.length > 0
    ? `<p>The pull request says this. This page didn't check it:</p>${list(own)}`
    : "<p>The pull request doesn't say in plain words what changed.</p>";
}

/** Where the steps are done. */
function whereSection({ pull, web }: PageFacts): string {
  const command = `<code>node engine/src/try/cli.ts --pr ${pull.number}</code>`;
  if (!web) {
    return `<p class="soft">Do these in the sample app: ${command}. Its tickets, GitHub and Claude are pretend.</p>`;
  }
  if (!web.address)
    return `<p class="soft">Do these in the app: ${command} opens it in your browser.</p>`;
  const said = web.seeded
    ? `<p class="soft">The script that made its sample data printed this last: ${text(web.seeded)}</p>`
    : "";
  return `<p>Do these in the app, open at <a href="${text(web.address)}">${text(web.address)}</a> until you close it.</p>
<p class="soft">${text(dataWords(web.seeded !== null))}</p>${said}`;
}

function clickSection(facts: PageFacts): string {
  const { notes, body, web } = facts;
  const noted = notes.clicks.length > 0;
  const written = noted ? notes.clicks : ownSteps(body);
  const own = written.length > 0;
  const whose = noted ? "" : "<p>The pull request says to do this. This page didn't check it:</p>";
  const intro = own
    ? whose
    : "<p>Nobody wrote steps for this change. These only show that the app still works:</p>";
  const steps = (own ? written : web ? WEB_STEPS : PLAIN_STEPS).map(
    (step) => `<li>${text(step.do)}<span>You should see: ${text(step.see)}</span></li>`,
  );
  return `${intro}<ol class="steps">${steps.join("\n")}</ol>
${whereSection(facts)}`;
}

const MARKS: Record<CriterionEvidence["status"], string> = {
  proven: "Has proof",
  unproven: "No proof yet",
  inconclusive: "Unclear",
  unmet: "Not met",
};

function criterion(one: CriterionEvidence): string {
  const proof = one.proof.map(
    ({ name, note, link }) =>
      `<span>${link ? `<a href="${text(link)}">${text(name)}</a>` : text(name)}: ${text(note)}</span>`,
  );
  const good = one.status === "proven" ? " good" : "";
  return `<li><strong class="mark${good}">${MARKS[one.status]}.</strong> ${text(one.text)}${proof.join("")}</li>`;
}

const CI: Record<Gate["state"], string> = {
  success: "GitHub's checks passed on this version.",
  "needs-label": "GitHub's checks passed on this version.",
  failure: "GitHub's checks failed on this version.",
  pending: "GitHub's checks are still running on this version.",
  missing: "GitHub's checks haven't run on this version.",
};

/** The check for changed tests, when it hasn't passed: GitHub reports it apart from the others. */
const GUARD: Record<Gate["state"], string> = {
  success: "",
  "needs-label": " Its check for changed tests hasn't got your approval.",
  failure: " Its check for changed tests failed.",
  pending: " Its check for changed tests is still running.",
  missing: " Its check for changed tests hasn't run.",
};

/** What the pull request says of its own proof. */
const ownProof = (body: string) => prose(body, ["## Evidence", "## Done criteria and proof"]);
/** A line of it that says something is still open. */
const UNSURE =
  /\bnot (?:yet )?(?:proven|tried|checked|tested|verified|explained)\b|\bunproven\b|\binconclusive\b/i;

function proofSection({ evidence, body }: PageFacts): string {
  const checks = `<p>${CI[evidence.ci.state]}${GUARD[evidence.guard.state]}</p>`;
  if (evidence.criteria.length > 0) {
    return `${checks}<ul class="proof">${evidence.criteria.map(criterion).join("\n")}</ul>`;
  }
  const own = ownProof(body)
    .filter((line) => !UNSURE.test(line))
    .slice(0, 6);
  const claims = own.length
    ? `<p>The pull request says this about its own proof. This page didn't check it:</p>${list(own)}`
    : "<p>The pull request gives no proof of its own.</p>";
  return `${checks}<p>No list of done criteria to check against: ${text(whyNone(evidence))}.</p>${claims}`;
}

/** Why there are no criteria, in the done check's words. */
const whyNone = ({ ticket, reasons }: EvidencePage) =>
  ticket
    ? `ticket #${ticket.number} lists none`
    : (reasons.find((one) => one.startsWith("the PR closes")) ?? "it has no ticket");

/** Everything open: the notes', the done check's, and what the pull request itself says is. */
function openPoints(facts: PageFacts): string[] {
  const { notes, evidence, body } = facts;
  const change = ownChange(facts).length > 0;
  const own = ownProof(body)
    .filter((line) => evidence.criteria.length === 0 && UNSURE.test(line))
    .map((line) => `The pull request says: ${line}`);
  const criteria = evidence.criteria
    .filter((one) => one.status !== "proven")
    .map((one) => `${one.text}: ${one.why}`);
  // Its lines about a criterion name only the number, and the proof section says it has no ticket.
  const checks = [...evidence.reasons, ...evidence.flags].filter(
    (one) => one !== NO_VERDICT && !/^(?:C\d+ is|the PR closes no) /.test(one),
  );
  return [
    ...notes.unproven,
    ...(change ? ["“What changed” is the pull request's own word for it."] : []),
    ...own,
    ...criteria,
    ...checks,
    "This page didn't read any AI review of the code.",
  ];
}

/** The user's one call, and the pick when the notes give none. */
function call({ pull, evidence }: PageFacts): [question: string, pick: string] {
  if (pull.state === "MERGED") {
    return ["Keep this, or undo it? It's already merged.", "Keep it, unless a step above fails."];
  }
  if (pull.state !== "OPEN") {
    return ["Leave this closed, or reopen it? It was never merged.", "Leave it closed."];
  }
  const blocked =
    evidence.reasons.some((one) => one !== NO_VERDICT) ||
    evidence.criteria.some((one) => one.status !== "proven");
  const asks = evidence.guard.state === "needs-label";
  const question = asks
    ? "Approve its changes to existing tests and merge it, or send it back?"
    : "Merge this, or send it back?";
  if (blocked) return [question, "Don't merge yet: see “Not proven” above."];
  return [
    question,
    asks
      ? "Look at the test changes first. Only if you approve them, try the steps above, and merge if they hold."
      : "Try the steps above, and merge if they hold.",
  ];
}

function callSection(facts: PageFacts): string {
  const [question, pick] = call(facts);
  const risk = prose(facts.body, ["## Merge Danger", "## Risk and rollback"]).slice(0, 4);
  const danger = risk.length
    ? `<p>The risk, in the pull request's words:</p>${list(risk)}`
    : "<p>Risk: unknown. The pull request doesn't say.</p>";
  return `<section class="call"><h2>Your call: ${question}</h2>
<p><strong>Suggested:</strong> ${text(facts.notes.pick ?? pick)}</p>
${danger}</section>`;
}

const STATES: Record<string, string> = { OPEN: "open", MERGED: "merged", CLOSED: "closed" };

/** The whole page, complete in itself. */
export function renderPage(facts: PageFacts): string {
  const { pull, evidence } = facts;
  const title = text(evidence.pr.title);
  const [question] = call(facts);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Try #${pull.number}: ${title}</title>
<style>${STYLE}</style>
</head>
<body><main>
<p class="soft"><a href="${text(evidence.pr.link)}">Pull request #${pull.number}</a>, ${STATES[pull.state] ?? "state unknown"}, at commit <code>${text(pull.head.slice(0, 7))}</code></p>
<h1>${title}</h1>
<p>One thing waits on you: ${question.charAt(0).toLowerCase()}${question.slice(1)}</p>
${pictureSection(facts.pictures)}
<h2>What changed</h2>
${changedSection(facts)}
<h2>Click these</h2>
${clickSection(facts)}
<h2>Proof</h2>
${proofSection(facts)}
<h2>Not proven</h2>
${list(openPoints(facts))}
${callSection(facts)}
</main></body>
</html>
`;
}
