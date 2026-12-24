---
'@substrat-run/cli': patch
---

`substrat push --check` now refuses a source with no pnpm lockfile, as a push does. An app inside a pnpm workspace that does not list it is refused only when its `dependencies` name something the root `package.json` lacks and no hoisting setting is in play; anything else the check cannot prove is a note naming the names. A missing `pnpm` is reported as such.
