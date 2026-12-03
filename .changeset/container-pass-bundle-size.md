---
"@substrat-run/contracts": minor
"@substrat-run/kernel": patch
"@substrat-run/cli": minor
---

A container pass no longer bundles the whole of `@substrat-run/contracts`: the pass SDK reads its one
attachment bound from the new import-free `@substrat-run/contracts/connector-attachment-limits`, so a
pass that does nothing bundles to about 10 KB instead of about 1.1 MB. `substrat push --check` now
bundles every container pass the way the push does and refuses one over the 5 MB cap, or one that does
not bundle, with the push's own message; both print each pass's bundled size.
