---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

adapter-cloudflare: with `SUBSTRAT_SWEEP_NET` bound, a scope whose alarm had lost due work, or that `compare` counts missed, writes a `substrat:sweep-net` row with the reason to its sweep record; a net starts only from a visit in the pulse window, so the scope still pulses for the dashboard; the row is written when a scope's reason changes, at most 20 a pass and one summary row; overdue counts on a scope that held a mark when the visit began, whatever its version (a reconcile makes the mark due rather than removing it), and repairs elsewhere are counted apart; an alarm its own run set past work it met is waiting, not late, and one set in the past that never fired is late; the drain says a lost executor retry it re-armed itself, where only the retries are the alarm's; the net's line carries the pass's length (K-69).
control-plane-api: the platform entry carries that sweeper.
