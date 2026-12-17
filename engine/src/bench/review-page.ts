// The blinded review page's HTML and script, served by review.ts. Deliberately plain (UX is a
// slow-down area): the ticket, the diff and three verdicts. Text goes in with textContent only.
export const REVIEW_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>iStack bench review</title>
<style>
  body { font: 14px/1.45 -apple-system, system-ui, sans-serif; margin: 24px; max-width: 1100px; }
  pre { background: #f6f6f6; padding: 12px; overflow: auto; white-space: pre-wrap; }
  .add { color: #116329; } .del { color: #a40e26; } .hunk { color: #6639ba; }
  button { font-size: 15px; padding: 6px 18px; margin-right: 8px; }
  .hint { color: #666; }
</style>
</head>
<body>
<h1>Bench review</h1>
<p id="status">Loading…</p>
<section id="item" hidden>
  <p class="hint">Timed from when this review opened until your verdict. Which arm made it is hidden.</p>
  <p><button data-verdict="ship">Ship</button><button data-verdict="fix">Fix</button><button data-verdict="reject">Reject</button></p>
  <h2>Ticket</h2>
  <pre id="ticket"></pre>
  <h2>Diff</h2>
  <pre id="diff"></pre>
</section>
<script src="/review.js"></script>
</body>
</html>
`;

export const REVIEW_JS = `"use strict";
let current = null;
const $ = (id) => document.getElementById(id);

function showDiff(text) {
  const pre = $("diff");
  pre.replaceChildren();
  for (const line of text.split("\\n")) {
    const span = document.createElement("span");
    if (line.startsWith("@@")) span.className = "hunk";
    else if (line.startsWith("+") && !line.startsWith("+++")) span.className = "add";
    else if (line.startsWith("-") && !line.startsWith("---")) span.className = "del";
    span.textContent = line + "\\n";
    pre.append(span);
  }
}

async function load() {
  const item = await (await fetch("/next")).json();
  if (item.done) {
    $("item").hidden = true;
    $("status").textContent = "All " + item.total + " reviews are recorded.";
    return;
  }
  current = item.position;
  $("status").textContent = "Review " + item.position + " of " + item.total;
  $("ticket").textContent = item.ticket;
  showDiff(item.diff);
  $("item").hidden = false;
  window.scrollTo(0, 0);
}

for (const button of document.querySelectorAll("button[data-verdict]")) {
  button.addEventListener("click", async () => {
    const response = await fetch("/verdict", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ position: current, verdict: button.dataset.verdict }),
    });
    if (!response.ok) {
      $("status").textContent = (await response.json()).error;
      return;
    }
    await load();
  });
}

load();
`;
