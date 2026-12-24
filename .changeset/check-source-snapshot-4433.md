---
'@substrat-run/cli': patch
---

`substrat push --check` now refuses a source with no pnpm lockfile, as a push does, and an app inside a pnpm workspace that does not list it is refused when the workspace root does not declare its dependencies.
