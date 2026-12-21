---
'@substrat-run/adapter-cloudflare': minor
---

One install index per app (`AppInstallIndexDO`), fed by each tenant's directory object from its alarm, at most every four minutes and only after a write. Where `DIRECTORY_INSTALL_INDEX_READS` is on, the directory answers one app's installs across tenants, the scope types they hold and a promote's reconcile count from it (K-68 step 3f).
