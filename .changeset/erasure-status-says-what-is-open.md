---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

An erasure's `done-here` status opens its note with what is still open: that this scope is done, and what the erasure is still owed, not confirmed at or does not know, by app. "Done means" reads "Done here means" there. `stillOwed.unconfirmedApps` names each app under `unconfirmed` with its slug, a reason code (`not-found`, `earlier-record-not-read` or `own-data-unknown`) and what to do next; `unconfirmed` is unchanged. A dependent line's `ownData.allRounds` sums every round of the erasure beside the newest round's counts, an owed line's `ownData.erasedSoFar` gives the rounds landed so far, the status and the owed list show the newest answer, kind and reason together, and a `done` status says when the last part finished (`finishedEverywhereAt`); `at` is unchanged.
