// The smallest web app that shows a click, a change and that it was kept: a list on one page, which its
// server remembers. It stands for another repo's app in the proofs of "Proof on the real app"
// (docs/architecture.md). No packages.
import { createServer } from "node:http";

const items = [];
const safe = (text) => text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`);
const page = () => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Sample list</title>
<style>body { font: 18px system-ui, sans-serif; margin: 3rem auto; max-width: 30rem }</style>
<h1>Things to do</h1>
<form method="post">
  <label>New item <input name="item" required></label>
  <button>Add</button>
</form>
<ul>${items.map((one) => `<li>${safe(one)}</li>`).join("")}</ul>
<p role="status">${items.length} in the list</p>
</html>`;

const server = createServer(async (request, response) => {
  if (request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    items.push(new URLSearchParams(body).get("item") ?? "");
    response.writeHead(303, { location: "/" }).end();
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page());
});
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  console.log(`Listening on http://localhost:${server.address().port}`);
});
