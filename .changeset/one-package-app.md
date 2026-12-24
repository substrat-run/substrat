---
'@substrat-run/cli': minor
'create-substrat': patch
---

`substrat push` and `push --check` warn about a lockfile below the app's root (an `app/package-lock.json` makes `app/` a project the root `pnpm install` never installs); a later version refuses it, and the hint for an undeclared UI now shows `"build": "vite build app"` instead of an `npm --prefix app` build.
