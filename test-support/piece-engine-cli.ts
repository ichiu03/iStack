// An engine in its own process for piece-world.ts: it looks at the pieces and the starts until nothing
// changes, on the world at its arguments. While the world's file `kill-after` says something, it is killed
// right after it did that: a git call whose words match it, a gh call, or "review", in the middle of a check.
// With `works` as its last argument it starts what is due first, and goes on until that has ended.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { inStore } from "../engine/src/conductor/store.ts";
import { KEY } from "./cant-do-world.ts";
import { PieceGithub } from "./piece-github.ts";
import { byTitle, enginesOf } from "./piece-world.ts";

const [dir = "", origin = "", prsFile = "", at = "", works = ""] = process.argv.slice(2);
const pattern = readFileSync(join(dir, "kill-after"), "utf8");
const bin = join(dir, "dying");

const github = new PieceGithub(dir, origin, prsFile);
const isIt = (what: string) => pattern !== "" && new RegExp(pattern).test(what);
const die = () => {
  process.kill(process.pid, "SIGKILL");
  return new Promise<never>(() => {});
};
github.after = (args) => {
  if (isIt(`gh ${args.join(" ")}`)) process.kill(process.pid, "SIGKILL");
};
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
const answers = byTitle({});
const reviewer = {
  ...answers,
  review: isIt("review") ? die : answers.review,
};
const engine = enginesOf(dir, env, github, { reviewer, now: () => new Date(at), partsMs: 20 });
const now = () =>
  inStore(join(dir, "conductor.db"), (store) =>
    JSON.stringify([
      store.ticket(KEY.repo, KEY.number)?.state,
      store.ticketPieces(KEY),
      github.writes,
    ]),
  );
let goes = works !== "";
if (goes) {
  await engine.starts.poll();
  await engine.starts.idle();
  void engine.runner.idle().then(() => {
    goes = false;
  });
}
for (let was = ""; goes || was !== now(); ) {
  was = now();
  if (goes) await setTimeout(20);
  await engine.pieces.poll();
  await engine.pieces.idle();
}
