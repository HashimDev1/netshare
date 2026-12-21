# Round 2 log: Content Change + E-commerce (branch `polish/round2-claude`)

Decisions made while working unattended, newest phase last.

## Setup

- Ports 8000 and 5173 were already used by another checkout, so this branch runs its backend on
  **8010** and its frontend on **5183** instead of the ports named in the brief. Nothing that was
  already running was stopped.
- Live tests use their own local database (`netshare_round2_claude`) so the schedulers of the other
  backends cannot pick up these monitors. SMTP is switched off for this backend: no test e-mail is sent.
- Full test suites run on an exported snapshot of each commit, without `.env`, in two backend shards
  with one database each. The result is compared with the same run on `master`.
- `master` already has failing tests (see the live test report). The bar for each phase is "no new failures".

## Phase 1: shared fixes

- `ServiceResultShell` is now a centred column of at most 1200px with side padding that grows with the
  viewport. Both monitor detail pages already use the shell, so no other width rule was needed.
  This affects every page that uses the shell, including pages owned by the other agent.
- `LineChart` accepts `series`; `normalizeGrade` accepts `−` (U+2212). Both requests are marked DONE.
- `REQUESTS-track-a.md` is empty, so there was nothing to apply from it.
