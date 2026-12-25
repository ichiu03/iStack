// A trial: fetches what this push's other runs have sent, while they work, and says whether each copy is whole.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
const say = (what) => console.log(`${new Date().toISOString()} watch: ${what}`);
const gh = (path) => execFileSync("gh", ["api", path], { maxBuffer: 1e8, stdio: ["ignore", "pipe", "pipe"] }).toString();
const said = new Map();
const until = Date.now() + 9 * 60_000;
while (Date.now() < until) {
  try {
    const { workflow_runs } = JSON.parse(gh(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=50`));
    for (const { id, name, status, conclusion } of workflow_runs) {
      if (!name.startsWith("Trial: ") || name === "Trial: watch") continue;
      const { artifacts } = JSON.parse(gh(`repos/${repo}/actions/runs/${id}/artifacts?per_page=100`));
      const groups = Map.groupBy(artifacts, (one) => one.name.replace(/-[ab]\.made-up$/, ""));
      for (const [group, all] of groups) {
        const got = all.map((one) => {
          try {
            const [n, body = "", hash] = gh(`repos/${repo}/actions/artifacts/${one.id}/zip`).split("\n");
            return { n: Number(n), whole: createHash("sha256").update(body).digest("hex") === hash };
          } catch (error) { return { n: 0, whole: false, why: String(error.stderr ?? error.message).trim().slice(0, 80) }; }
        });
        const best = Math.max(0, ...got.filter((one) => one.whole).map((one) => one.n));
        const line = `${name} ${status}/${conclusion} ${group}: ${all.length} there, newest whole ${best}${best ? "" : " NONE WHOLE"} ${got.filter((one) => !one.whole).map((one) => one.why ?? "half").join("; ")}`;
        if (said.get(group) !== line) say(line);
        said.set(group, line);
      }
    }
  } catch (error) { say(`couldn't look: ${String(error.stderr ?? error.message).slice(0, 200)}`); }
  await new Promise((done) => setTimeout(done, 1500));
}
