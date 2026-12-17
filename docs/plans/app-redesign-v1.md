# App redesign v1

**Decision (the user, 2026-12-17):** direction C's layout ("the line") with direction B's warmth.

- **Layout (C):** tickets travel along stations — needs a yes, approved, running, in review, merged —
  with Needs you as a side track and an inspector panel holding the controls or the live log.
  Follows system light/dark.
- **Warmth (B):** B's plain-language reason box and its quick open-card approve / send back, inside
  C's inspector; B's friendlier type, spacing and motion (stamp on approve, undo toast).
- Mockups: `docs/design/direction-cb.html` is the combined target (the user, 2026-12-17: keep C's
  terracotta accent, not B's indigo). Sources: `direction-c.html`, `direction-b.html`.

**Starts after** conductor phase 4 (PR #39) merges, since both change the approval screen and phase 4
adds the run log the Running station shows.

**Done when** (draft, to confirm in the brief):
- Approvals, Settings and Ledger use the new look; every existing e2e test still passes unchanged
  in behaviour (selectors may move with a listed reason).
- Keyboard: J/K move, A approve, S send back, Z undo; focus always visible.
- Honours Reduce Motion; contrast at least 4.5:1 for text, in light and dark.
- Proof: screenshots of each screen in light and dark, plus a short screen recording of approve → run.
