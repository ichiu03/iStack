// What the window's tests of the cloud share: GitHub's pretend machines, two tickets, one of which needs
// the Mac, and an agent there that works until it is let go.
import { writeFile } from "node:fs/promises";
import { newKeys } from "../engine/src/conductor/cloud-seal.ts";
import { cloudGhBin } from "../test-support/cloud-gh-cli.ts";
import { type CloudHub, keyFile } from "../test-support/cloud-github.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET, type RunIssue } from "../test-support/worker-fake.ts";
import { BODY, expect, IDS, type Shown } from "./window.ts";

/** The cloud is asked every 15 seconds where a run is, and a slow machine is given twice that. */
export const SOON = { timeout: 60_000 };
const ticket = (number: number, title: string, waits: string): RunIssue => {
  const body = `${BODY}\n### Waits for\n${waits}\n`;
  return { ...issue(number, DOCS_TICKET, { title }), body };
};
export const ISSUES = [
  ticket(21, "Say what the app does", "none"),
  ticket(22, "Sign the app", "needs the Mac: Xcode"),
];

export const hubOf = (s: Shown): CloudHub => ({
  ...{ dir: s.file("hub"), origin: s.w.origin, agent: s.file("cloud-agent") },
});

/** An agent that works until the test lets it go, then asks for its PR. */
export async function pretend(s: Shown, more: string): Promise<void> {
  await cloudGhBin(s.w.bin, hubOf(s));
  const script = `#!/bin/sh
cat > /dev/null
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
echo Said > said.md
git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'Say it'
while [ ! -e '${s.file("go")}' ]; do sleep 0.2; done
echo 'Say what the app does' > "$box/pr-title.txt"
echo 'It says it.' > "$box/pr-body.md"
echo '{"type":"result","subtype":"success","is_error":false}'
`;
  await writeFile(s.file("cloud-agent"), script, { mode: 0o755 });
  const { publicKey, privateKey } = newKeys();
  await writeFile(keyFile(hubOf(s)), privateKey);
  await writeFile(s.file("settings"), `${more}cloud_key=${publicKey}\n`);
  await s.w.plan({ 21: ["held-pr"], 22: ["held-pr"] });
}

export async function approve(s: Shown, number: number): Promise<void> {
  await s.select(number);
  await s.action("approve").click();
  await expect(s.by(IDS.note)).toContainText("Approved");
}
