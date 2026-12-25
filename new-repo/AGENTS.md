# AGENTS.md

What you can't find in the code. In an iStack run, the brief's "This run" section comes before this file.

## A mistake that can happen twice
Stop it in the first of these that works: code that leaves no way to make it, types, a lint rule, a test. A line here
comes last, and goes once one of those does its job.

## Before you hand in
CI's `check` runs `pnpm lint`, `pnpm dupes`, `pnpm test`, `pnpm build` and `pnpm e2e`. Run them all, but for those your
brief says you can't.

## Tests
- Unit tests stand beside the code as `*.test.ts` or `*.test.tsx`. Page tests are `e2e/*.spec.ts`. Any other name runs nowhere.
- Helpers go in `e2e/` or `test-support/`, and Vitest's settings in `vitest.config.ts`. The guard protects only those places.
- A new test must fail on the old code, or CI's new-tests check fails.
- Changing or deleting a test, or a file that judges tests (settings, `package.json`, `.github/`, this file), fails the guard
  until the user adds `tests-approved`. Say why under "Test changes". Never add or remove a label yourself.
- A flaky test has a cause. Fix that. Never re-run until green, and never add a sleep.

## Where risky code goes
Code that keeps data goes in `src/storage/`, sign-in in `src/auth/`, changes to stored data in `src/migrations/`.
`.istack/risk.yaml` knows high-risk work by those names.

## Types
What comes from outside (JSON, storage, the network) is `unknown`. Check it once where it comes in and give it a type there.
`as` is an error, because it claims a type that nobody checked.

## Opening the app for a proof
iStack opens it with `dev` on the port in `PORT`, with no network, no login and no other server. Once a page needs data or an
account to show anything, add a script that makes made-up ones and name it in `package.json`: `"istack": { "seed": "seed" }`.

## Stop and report
When a done criterion looks wrong or can't be met, when something can't be undone, or after two failed tries at the same thing.

## Private
This repo is private. Never write its name, code or data anywhere else, iStack's public repo included.
