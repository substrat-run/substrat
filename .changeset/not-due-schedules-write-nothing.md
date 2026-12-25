---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
'@substrat-run/dashboard': patch
---

A schedule that was not due leaves no sweep-run row. A pass that ran nothing and failed nothing queued one `skipped` row per schedule per scope, and the directory stored each with its indexes. Only a run, a failure, a schedule switched off or held (now with its reason in the row), a bound connector with no sweeper and a freshness verdict that never landed are recorded now, plus one `skipped` schedule row about every ten minutes per scope so the dashboard still sees its sweeper (`schedulePulseDue`). The control plane drops a reason-less `skipped` schedule row from an older package, keeping that pulse. A scope's schedule-state row is written only when its time, status or call changed.
