---
'@substrat-run/cli': minor
---

`substrat push` and `push --check` now refuse a lockfile below the app's root (an `app/package-lock.json` makes `app/` a project the root `pnpm install` never installs); 0.104.0 only warned. The message names the file and the fix: move `app/`'s dependencies into the root `package.json`, set `runtimeNeeds.build` to `vite build app` (or list `app` in `pnpm-workspace.yaml`), delete the lockfile and run `pnpm install` at the root.
