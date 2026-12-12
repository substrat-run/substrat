---
'@substrat-run/dashboard': patch
---

The GitHub App webhook routes `push` and `check_run` deliveries to the push and rerun boundaries, behind `GITHUB_PUSH_BUILDS`, which is off. Nothing changes while it is off.
