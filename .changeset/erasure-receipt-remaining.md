---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
---

An erasure receipt says what the erasure left in the scope: the files on the records it blanked or deleted, the files uploaded under the person's id on other records, and the kept columns that can hold text, by name, with the rule they are chosen by. Record types the count does not look at (a custom erasure, or none) are named as not counted. Counted before the erasure writes, and never a reason for the erasure or its receipt to fail: `remaining` is absent and `remainingNotes` says "not counted" when the app answers without a count or a read of it fails, and a count that cannot be made is `null`, never zero.
