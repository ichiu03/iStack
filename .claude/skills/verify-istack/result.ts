// Writes a run's result page: one HTML file with each done criterion, its picture and whether it
// passed, failed or wasn't checked. It takes nothing on trust that the run's own log can answer.
//   node result.ts <run> criteria "<C1>" "<C2>" ...
//   node result.ts <run> C1 pass|fail|unchecked --note "<what was seen>" [--picture <name>]
//                        [--tried "double click: only one was filed"] ...
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Action, ROOT, readActions, readRun, said, stop } from "./run-files.ts";

type State = "pass" | "fail" | "unchecked";
interface Criterion {
  id: string;
  text: string;
  state: State;
  note: string;
  pictures: string[];
  /** What came of each way to break it that was tried. */
  tried: Record<string, string>;
}

/** The ways to break it, each with the verb that shows in the log when it was really tried. */
const WAYS: Record<string, RegExp> = {
  "double click": /^dblclick /,
  "wrong order": /^(click|press|dblclick) /,
  empty: /^(click|press) /,
  "very long": /^long /,
  restart: /^(restart|quit|open)$/,
  "smallest window": /^size 1100 720$/,
  "keyboard only": /^press /,
};
const USES = /^(click|dblclick|type|long|press|quit|restart) ?/;

const [name, first = "", ...rest] = process.argv.slice(2);
const run = readRun(name);
const file = join(run.evidence, "results.json");
const actions = readActions(run.evidence).filter((one) => one.ok);

/** The picture was taken in this run, after the window was used. */
function checkPicture(picture: string, state: State) {
  const at = actions.findIndex((one) => one.line === `shot ${picture}`);
  if (at < 0 || !existsSync(join(run.evidence, `${picture}.png`))) {
    stop(`No picture ${picture} was taken in this run.`);
  }
  if (state === "pass" && !actions.slice(0, at).some((one) => USES.test(one.line))) {
    stop(`Nothing had been done in the window when ${picture} was taken: that proves nothing.`);
  }
}

function readTried(list: string[]): Record<string, string> {
  const tried = list.map((one) => {
    const [way = "", ...seen] = one.split(":");
    const shown = WAYS[way];
    if (!shown) stop(`"${way}" isn't one of: ${Object.keys(WAYS).join(", ")}.`);
    if (!seen.join(":").trim()) stop(`Say what happened: --tried "${way}: ..."`);
    if (!actions.some((action) => shown.test(action.line))) {
      stop(`The log shows no "${way}" in this run, so it can't be reported as tried.`);
    }
    return [way, seen.join(":").trim()];
  });
  return Object.fromEntries(tried);
}

function judge(all: Criterion[], id: string, args: string[]) {
  const { values, positionals } = parseArgs({
    ...{ args, allowPositionals: true },
    options: {
      note: { type: "string", default: "" },
      picture: { type: "string", multiple: true, default: [] },
      tried: { type: "string", multiple: true, default: [] },
    },
  });
  const one = all.find((criterion) => criterion.id === id) ?? stop(`There is no ${id}.`);
  const state = positionals[0] as State;
  if (!["pass", "fail", "unchecked"].includes(state)) stop("Say pass, fail or unchecked.");
  if (!values.note) stop("Say what you saw, or why it wasn't checked: --note.");
  if (state === "pass" && !values.picture.length) stop("A pass needs a --picture.");
  for (const picture of values.picture) checkPicture(picture, state);
  const tried = { ...one.tried, ...readTried(values.tried) };
  Object.assign(one, { state, note: values.note, pictures: values.picture, tried });
}

const safe = (text: string) =>
  text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`).replaceAll(run.temp, "(temp folder)");
const WORDS = { pass: "Pass", fail: "Fail", unchecked: "Not checked" };

function picture(name: string): string {
  const data = readFileSync(join(run.evidence, `${name}.png`)).toString("base64");
  return `<figure><img alt="${safe(name)}" src="data:image/png;base64,${data}"><figcaption>${safe(name)}</figcaption></figure>`;
}

function section({ id, text, state, note, pictures, tried }: Criterion): string {
  const ways = Object.keys(WAYS).map(
    (way) => `<li><b>${way}:</b> ${tried[way] ? safe(tried[way]) : "<i>not tried</i>"}</li>`,
  );
  return `<section class="${state}"><h2><span>${WORDS[state]}</span> ${id}. ${safe(text)}</h2>
<p>${safe(note || "Nobody has looked at this yet.")}</p>${pictures.map(picture).join("")}
<h3>Trying to break it</h3><ul>${ways.join("")}</ul></section>`;
}

const row = ({ at, line, ok, answer }: Action) =>
  `<li${ok ? "" : ' class="no"'}><time>${at.slice(11, 19)}</time> <code>${safe(line.slice(0, 200))}</code> ${safe(answer.slice(0, 200))}</li>`;

function page(all: Criterion[]): string {
  const count = (state: State) => all.filter((one) => one.state === state).length;
  const commit = said("git", "-C", ROOT, "rev-parse", "--short", "HEAD").trim();
  const changed = said("git", "-C", ROOT, "status", "--porcelain", "-uno").trim() !== "";
  const when = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>What was checked</title>
<meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:60rem;margin:2rem auto;padding:0 1rem}
section{border-left:6px solid #888;padding:.1rem 1rem;margin:2rem 0}.pass{border-color:#2a9d4a}.fail{border-color:#d43c3c}
h2{font-size:1.15rem}h2 span{font-size:.85rem;border:1px solid;border-radius:1rem;padding:.1rem .6rem;margin-right:.3rem}
h3{font-size:1rem}figure{margin:1rem 0}img{max-width:100%;border:1px solid #8886}figcaption,time{opacity:.7;font-size:.85rem}.no{color:#d43c3c}</style>
<h1>${count("pass")} passed, ${count("fail")} failed, ${count("unchecked")} not checked</h1>
<p>The real app at commit ${commit}${changed ? ", with changes not committed yet" : ""}, on a pretend GitHub and a pretend
Claude, ${safe(when)}. A pass means only that what is written here was done and seen.</p>
${all.map(section).join("\n")}
<details><summary>Everything that was done, in order</summary><ol>${readActions(run.evidence).map(row).join("")}</ol></details></html>
`;
}

let all = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Criterion[]) : [];
if (first === "criteria") {
  if (all.length) stop("The criteria are set already; start another run to change them.");
  if (!rest.length) stop("Give the criteria, each in quotes.");
  all = rest.map((text, i) => ({
    ...{ id: `C${i + 1}`, text, state: "unchecked" as const, note: "" },
    ...{ pictures: [], tried: {} },
  }));
} else judge(all, first, rest);
writeFileSync(file, JSON.stringify(all, null, 1));
writeFileSync(join(run.evidence, "results.html"), page(all));
console.log(all.map(({ id, state, text }) => `${id} ${WORDS[state]}: ${text}`).join("\n"));
console.log(join(run.evidence, "results.html"));
