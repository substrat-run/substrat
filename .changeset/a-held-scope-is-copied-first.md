---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": patch
---

An app that was suspended or archived while its database was changed by a release is copied before it is active again. A copy that fails refuses the unsuspend or unarchive unless `acknowledge.withoutCopy` is given, and an archived app that no longer holds its data stays archived. Where nobody can say whether it does (the app refuses, is too old to say, does not answer, or has no deployment), it is unarchived only with `acknowledge.unverified`, and the audit row records why. A refusal lists every acknowledgement it asks for in `acknowledge`. The answer and the audit row name the copy. A subject's erasure from such an app copies it first and goes on if that fails. The read of a subject's data copies it first too, and is refused, to be tried again, if that fails; once a deletion has begun on its stores no copy is tried, and the audit row says so.
