---
'@substrat-run/cli': minor
---

Add `substrat repo access <slug>`, a ten-minute read credential for an app's own repository (printed only with `--json`), and `substrat git-credential`, a git credential helper that hands git a fresh read token for a hosted project's repository on every request and keeps none on disk. `substrat repo setup-git <slug>` makes it git's only helper for that host, and `--undo` removes it.
