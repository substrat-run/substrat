---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": patch
---

An app that was suspended or archived while its database was changed by a release is copied before it is active again. A copy that fails refuses the unsuspend or unarchive unless `acknowledge.withoutCopy` is given, and an archived app that no longer holds its data stays archived. The answer and the audit row name the copy. A subject's erasure from such an app copies it first and goes on if that fails. The read of a subject's data copies it first too, and is refused, to be tried again, if that fails.
