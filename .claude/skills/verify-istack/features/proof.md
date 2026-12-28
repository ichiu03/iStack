# Proof and results

A finished ticket shows, for each done item, whether it is proven and by what. The results panel gives
the numbers: what shipped, what it cost, what was undone and the user's review time.

## Sub-features
- `proof-items` marks each done item proven or not proven, and says why.
- `proof-open` opens the pull request on GitHub.
- `results` shows four numbers, each against the time before.
- `results-window` changes between 7 days, 30 days and all time.

## How to get to it (user POV)
- Click a finished ticket: in Needs you, or in Ready to try while merging by itself is on.
- Click Open pull request on it.
- Click the results button in the Shipped group (each look words it differently).

## Driving it with drive.ts
Preconditions:
- A fresh run; #7 is in Needs you (`board`).

- **Proven.** `click card:7`, `see ticket-done:proved "Proved by e2e/answer.spec.ts, answer.png"`.
- **Not proven.** `see ticket-done:unproven "Not proven"`. It says why.
- **Pull request.** `click ticket-action:openPr`. `links` ends with `/pull/107`.
- **Results.** `click open-results`, `see results-figure`, `text panel`. For 30 days: 1 shipped, $4.50
  per shipped ticket, 1 of 2 undone, 14.0 minutes of review.
- **Another time.** `click results-window@1`, `see results-figure "None shipped yet"`.
- **Close.** `press Escape`. The keyboard is back on `open-results`.
- **Proof.** A `shot` of #7 once both items are judged, one of the results, and `links`.

## Gotchas
- At first every item says "Looking for proof…". A picture taken then proves nothing: wait for
  `ticket-done:proved`.
- Links are written down, never opened.
- The numbers above are the samples'. Each run you start adds its own, so check them before any.
- The Shipped group counts merged tickets, the results count what the ledger has. Here they differ on
  purpose.
