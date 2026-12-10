---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

K-69: a team's platform usage breaks each app's fixed-cadence rows out of its rows written and read as a "scheduled wakes" line (`scheduledWakes`, `scheduledWakesCounted`), priced as the rows it came from, so the total is the same; the dashboard's usage view shows it.
