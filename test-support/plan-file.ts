// A plan as an agent may write one, for the pretend agents: with markup, paths, a login, an address and code.
export const PLAN_FILE = `# Plan
## What will change
The **saved settings** in \`engine/src/settings.ts\` are locked with a key, as @octocat asked.
- Old files still open, see [the notes](docs/notes.md).

\`\`\`
unlock(old) ?? forget(old)
\`\`\`

## What could break
- A file from before can't be read any more. <b>You</b> would notice at once.
## How it will be proven
1. You see the old file open, and the new one unreadable in /Users/someone/.istack/settings.
`;
