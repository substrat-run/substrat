---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

A retention for version archive scripts, switched off: with `ARCHIVE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a bounded number of archive scripts per pass that nothing runs or names (`archiveScriptDeleteRefusal`): never one production, an earlier major, a live scope, an environment or an unfinished copy uses, none younger than 14 days, and none of the last five versions a channel was promoted to. `report` logs what it would delete. The version is kept and marked `bundlePrunedAt` (`HostAdmin.markVersionBundlePruned`, a directory column on both hosts, audited as `pruneVersionBundle`; the directory refuses a bind onto a marked version, and `HostAdmin.clearVersionBundlePruned` takes a mark back when a hold read after it still needs the script, audited as `unpruneVersionBundle`), and a promote, backout, serve, bind or preview of it is refused with a 409 that asks for a push. A push whose registration fails now deletes the script it uploaded unless a version records it.
