---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

kernel: a drain report says when the scope's alarm owns all of its executor work (`alarmOwned`), a schedule report counts the skips that alarm holds (`byAlarm`), and a freshness report says when the alarm took the checks (`byAlarm`); each says `overdue` where the alarm had lost work that was due (K-69).
adapter-cloudflare: behind `SUBSTRAT_SWEEP_NET` (off by default; `compare` or `on`), the scope sweeper visits a scope whose alarm owns all of its work every twenty minutes instead of every pass. `compare` still visits every scope and counts the visits the net would have skipped that did work or found the alarm lost (K-69). The mark is keyed on the version and the alarm switches.
control-plane-api: the platform entry carries the sweeper with the net.
