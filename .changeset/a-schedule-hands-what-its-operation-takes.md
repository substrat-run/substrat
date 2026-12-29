---
'@substrat-run/cli': patch
---

`substrat push` and `push --check` refuse a schedule whose operation does not accept the input the schedule hands it, naming both; such a schedule failed on every run.
