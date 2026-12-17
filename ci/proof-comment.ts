// CI's proof on its pull request: one comment with each job's result, the run link and the e2e
// screenshots, posted once and then updated in place. `.github/workflows/proof.yml` runs this with a
// write token after CI finishes, so it reads only run metadata and artifacts through the API, and
// everything it reads from them (job and step names, file names) is untrusted data.

/** Starts the comment, so the next run finds and updates it instead of adding another. */
export const MARKER = "<!-- istack:ci-proof -->";
/** The only author whose marked comment is updated: GITHUB_TOKEN posts as this bot. */
export const BOT = "github-actions[bot]";
/** The artifact `ci.yml` uploads Playwright's output to. */
export const E2E_ARTIFACT = "e2e-results";

export interface Run {
  id: number;
  event: string;
  head_sha: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  head_repository: { full_name: string } | null;
}

export interface Step {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: Step[];
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
}

interface Pull {
  number: number;
  state: string;
  head: { sha: string; repo: { full_name: string } | null };
}

interface Comment {
  id: number;
  body?: string;
  user: { login: string } | null;
}

/** The GitHub REST API, rooted at the API URL; injected so tests can fake it. */
export interface GitHub {
  get<T>(path: string): Promise<T>;
  send(method: "POST" | "PATCH", path: string, body: unknown): Promise<void>;
  download(path: string): Promise<Buffer>;
}

/** Where the comment's links point: the web host and the repository, never a URL from the API. */
export interface Site {
  server: string;
  repo: string;
}

/** What the screenshots section shows: the artifact, and its PNGs or why they can't be listed. */
export interface Screenshots {
  artifactId: number;
  files: string[];
  error?: string;
}

const EOCD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const CENTRAL_HEADER = 0x02014b50;

/** The file names in a zip, read from its central directory (no zip64: CI's artifacts are small). */
export function zipEntryNames(zip: Buffer): string[] {
  const end = zip.lastIndexOf(EOCD);
  if (end < 0 || end + 22 > zip.length) throw new Error("not a zip file");
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error("zip64 archives aren't supported");
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== CENTRAL_HEADER) throw new Error("corrupt zip directory");
    const nameLength = zip.readUInt16LE(offset + 28);
    const rest = nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    names.push(zip.toString("utf8", offset + 46, offset + 46 + nameLength));
    offset += 46 + rest;
  }
  return names;
}

/**
 * Untrusted text as an inline code span: no markdown, links, mentions or HTML inside it, and no
 * character that could end the span or the table cell around it.
 */
export function code(text: string): string {
  return `\`${text.slice(0, 120).replace(/[^\x20-\x7e]|[`|\\]/g, "_")}\``;
}

/** A status or conclusion from the API, shown only if it looks like one of GitHub's values. */
function result(status: string, conclusion: string | null): string {
  const value = conclusion ?? status;
  return /^[a-z_]{1,30}$/.test(value) ? value : "unknown";
}

/** Steps worth a row: the workflow's own, not the runner's set-up, clean-up and post steps. */
function shownSteps(job: Job): Step[] {
  const runner = (name: string) =>
    name === "Set up job" || name === "Complete job" || name.startsWith("Post ");
  return (job.steps ?? []).filter((step) => !runner(step.name));
}

function screenshotSection(runUrl: string, shots: Screenshots | null): string[] {
  const heading = "### Screenshots";
  if (!shots) return [heading, `CI uploaded no \`${E2E_ARTIFACT}\` artifact on this run.`];
  const link = `[\`${E2E_ARTIFACT}\` artifact](${runUrl}/artifacts/${shots.artifactId})`;
  if (shots.error) return [heading, `Couldn't list the ${link}: ${code(shots.error)}.`];
  if (shots.files.length === 0) return [heading, `The ${link} holds no screenshots.`];
  const count = shots.files.length === 1 ? "1 screenshot" : `${shots.files.length} screenshots`;
  return [
    heading,
    `${count} in the ${link} (a zip; open it from the link):`,
    "",
    ...shots.files.map((file) => `- ${code(file)}`),
  ];
}

/** The comment's body: the marker, the run, a row per job and step, and the screenshots. */
export function renderComment(site: Site, run: Run, jobs: Job[], shots: Screenshots | null) {
  const runUrl = `${site.server}/${site.repo}/actions/runs/${run.id}`;
  const rows = jobs.flatMap((job) => {
    const jobUrl = `${runUrl}/job/${job.id}`;
    return [
      `| [${code(job.name)}](${jobUrl}) | ${result(job.status, job.conclusion)} |`,
      ...shownSteps(job).map(
        (step) =>
          `| [${code(step.name)}](${jobUrl}#step:${step.number}:1) | ${result(step.status, step.conclusion)} |`,
      ),
    ];
  });
  return [
    MARKER,
    "## Proof from CI",
    "",
    `[CI run ${run.id}](${runUrl}) (attempt ${run.run_attempt}) on \`${run.head_sha.slice(0, 7)}\`: ` +
      `**${result(run.status, run.conclusion)}**. The Proof workflow writes this from CI's own ` +
      "results and rewrites it after every run; don't edit it.",
    "",
    "| Job or step | Result |",
    "| --- | --- |",
    ...rows,
    "",
    ...screenshotSection(runUrl, shots),
    "",
  ].join("\n");
}

const isPng = (name: string) => name.toLowerCase().endsWith(".png");

async function screenshots(github: GitHub, repo: string, runId: number) {
  const { artifacts } = await github.get<{ artifacts: Artifact[] }>(
    `/repos/${repo}/actions/runs/${runId}/artifacts?name=${E2E_ARTIFACT}&per_page=100`,
  );
  const artifact = artifacts.find((one) => one.name === E2E_ARTIFACT && !one.expired);
  if (!artifact) return null;
  try {
    const zip = await github.download(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`);
    return { artifactId: artifact.id, files: zipEntryNames(zip).filter(isPng).sort() };
  } catch (error) {
    return { artifactId: artifact.id, files: [], error: (error as Error).message };
  }
}

/** The open PR this run tested: from this repo, with the run's commit still its head. */
async function pullFor(github: GitHub, repo: string, sha: string): Promise<number | undefined> {
  const pulls = await github.get<Pull[]>(`/repos/${repo}/commits/${sha}/pulls?per_page=100`);
  const pull = pulls.find(
    (one) => one.state === "open" && one.head.sha === sha && one.head.repo?.full_name === repo,
  );
  return pull?.number;
}

async function existingComment(github: GitHub, repo: string, pull: number) {
  for (let page = 1; ; page++) {
    const comments = await github.get<Comment[]>(
      `/repos/${repo}/issues/${pull}/comments?per_page=100&page=${page}`,
    );
    const ours = comments.find((one) => one.user?.login === BOT && one.body?.startsWith(MARKER));
    if (ours || comments.length < 100) return ours;
  }
}

/** Why a run gets no comment, or undefined if it should get one. */
function skipReason(run: Run, repo: string): string | undefined {
  if (run.event !== "pull_request") return `the run was for a ${run.event} event, not a PR`;
  if (run.head_repository?.full_name !== repo) return "the run tested a fork's branch";
  if (!/^[0-9a-f]{40}$/.test(run.head_sha)) return "the run's head SHA isn't a commit SHA";
  return undefined;
}

/** Posts or updates the proof comment for one CI run; returns what it did, for the log. */
export async function postProof(github: GitHub, site: Site, runId: number): Promise<string> {
  const { repo } = site;
  const run = await github.get<Run>(`/repos/${repo}/actions/runs/${runId}`);
  const skip = skipReason(run, repo);
  if (skip) return `Skipped: ${skip}.`;
  const pull = await pullFor(github, repo, run.head_sha);
  if (pull === undefined)
    return `Skipped: no open PR from ${repo} has ${run.head_sha} as its head.`;
  const { jobs } = await github.get<{ jobs: Job[] }>(
    `/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`,
  );
  const body = renderComment(site, run, jobs, await screenshots(github, repo, runId));
  const existing = await existingComment(github, repo, pull);
  if (existing) {
    await github.send("PATCH", `/repos/${repo}/issues/comments/${existing.id}`, { body });
    return `Updated comment ${existing.id} on PR #${pull}.`;
  }
  await github.send("POST", `/repos/${repo}/issues/${pull}/comments`, { body });
  return `Posted the proof comment on PR #${pull}.`;
}
