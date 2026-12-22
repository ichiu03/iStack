# App redesign v1

**Superseded 2026-12-21** by `app-looks-v1.md`. Kept until that ships, for what parts 1 and 2 proved.

**Decision (the user, 2026-12-17):** direction C's layout ("the line") with direction B's warmth.

- **Layout (C):** tickets travel along stations — needs a yes, approved, running, in review, merged —
  with Needs you as a side track and an inspector panel holding the controls or the live log.
  Follows system light/dark.
- **Warmth (B):** B's plain-language reason box and its quick open-card approve / send back, inside
  C's inspector; B's friendlier type, spacing and motion (stamp on approve, undo toast).
- Mockups: `docs/design/direction-cb.html` is the combined target (the user, 2026-12-17: keep C's
  terracotta accent, not B's indigo). Sources: `direction-c.html`, `direction-b.html`.

**Started after** conductor phase 4 (PR #39) merged. Part 1 (#67) shipped the shell, Settings and
Ledger; part 2, Approvals along the line with the keys, is #86 (open).

**Done when** (draft, to confirm in the brief):
- [ ] Approvals, Settings and Ledger use the new look; every existing e2e test still passes
  unchanged in behaviour (selectors may move with a listed reason). Part 1 done: the shell,
  Settings and Ledger (PR #67: CI run 50164453999, 22 e2e passed, none edited;
  `e2e/theme.spec.ts`). Approvals waits for #86.
- [ ] Keyboard: J/K move, A approve, S send back, Z undo; focus always visible. Part 1 done: focus
  visible on every Tab stop (PR #67, `e2e/theme.spec.ts`). The keys wait for #86.
- [ ] Honours Reduce Motion; contrast at least 4.5:1 for text, in light and dark. Part 1 done:
  every animation takes its duration from a `--dur-*` token Reduce Motion zeroes, and every text
  pair the window uses is 4.5:1 or more (PR #67's contrast table, `e2e/theme.spec.ts`).
  Approvals' new screens wait for #86.
- [ ] Proof: screenshots of each screen in light and dark, plus a short screen recording of
  approve → run. Part 1 done: `docs/proof/redesign-shell/` (shell, Settings, Ledger, light and
  dark). Approvals' screenshots and the recording wait for #86.
