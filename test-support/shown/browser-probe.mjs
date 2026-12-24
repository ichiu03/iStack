// Behind the lock, for browser-mac.ts: starts the sample web app, opens it in Playwright's headless browser,
// clicks through it and says, as JSON on its last line, what came of each thing it tried.
//
//   node browser-probe.mjs <playwright-core> <browser> <the app's folder> <its port> <another server's port>
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [playwright = "", executablePath = "", app = "", port = "", other = ""] =
  process.argv.slice(2);
const { chromium } = await import(pathToFileURL(join(playwright, "index.mjs")).href);
const tried = {};
const attempt = async (what, work) => {
  tried[what] = await work().then(String, (error) => `refused: ${error.message.split("\n")[0]}`);
};

const server = spawn(process.execPath, [join(app, "server.mjs")], {
  ...{ env: { ...process.env, PORT: port }, stdio: ["ignore", "pipe", "inherit"] },
});
await once(server.stdout, "data");
let browser;
await attempt("the browser starts", async () => {
  const args = ["--no-sandbox", "--no-proxy-server"];
  browser = await chromium.launch({ executablePath, args, timeout: 60_000 });
  return browser.version();
});
if (browser) {
  const page = await browser.newPage();
  await attempt("the page opens", async () =>
    (await page.goto(`http://localhost:${port}/`)).status(),
  );
  await attempt("a click changes it", async () => {
    await page.getByLabel("New item").fill("Milk");
    await page.getByRole("button", { name: "Add" }).click({ timeout: 10_000 });
    return page.getByRole("status").innerText();
  });
  await attempt("a picture", async () => (await page.screenshot()).length);
  await attempt("it can make a video", () =>
    page.evaluate(async () => {
      const encoder = new VideoEncoder({ output() {}, error() {} });
      encoder.configure({ codec: "vp8", width: 640, height: 480 });
      const frame = new VideoFrame(document.createElement("canvas"), { timestamp: 0 });
      encoder.encode(frame, { keyFrame: true });
      frame.close();
      await encoder.flush();
      return encoder.state;
    }),
  );
  const get = (url) =>
    page.evaluate((to) => fetch(to, { mode: "no-cors" }).then(() => "REACHED"), url);
  await attempt("page: another server here", () => get(`http://127.0.0.1:${other}/`));
  await attempt("page: outside", () => get("https://registry.npmjs.org/"));
  await browser.close();
}
await attempt("app: another server here", async () => {
  await fetch(`http://127.0.0.1:${other}/`);
  return "REACHED";
});
await attempt("app: opens another port", async () => {
  const more = createServer().listen(0, "127.0.0.1");
  await once(more, "listening");
  more.close();
  return "REACHED";
});
await attempt("app: outside", async () => {
  await fetch("https://registry.npmjs.org/");
  return "REACHED";
});
server.kill();
await once(server, "close");
console.log(JSON.stringify(tried));
