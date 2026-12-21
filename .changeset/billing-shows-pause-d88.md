---
"@substrat-run/dashboard": patch
---

Billing shows a team's background pause (D-88): when the control plane reports `backgroundPause` on the allowance read, a notice says that background work and new builds are paused, that apps still answer reads and nothing is deleted, until when, and that adding a card lifts it. Nothing shows when it is not paused or the plane does not report it.
