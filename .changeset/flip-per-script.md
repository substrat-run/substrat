---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A script moves to `signed-only` on its own counts: one app's refusals or faults hold that app, not the fleet. The counts are read by the hour, so a day or a week is exact, and the version must have run for the whole window, which no schedule of the app may be slower than.
