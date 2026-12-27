---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A rewind across a subject erasure is refused, whatever `force` says: when an erasure reached the scope at, after or shortly before the bookmark's recorded time (`REWIND_ERASURE_MARGIN_MS`), when one is owed there, or, for a bookmark of no known time, when the scope ever had one. The control plane's `rewindScope` judges by the admin log, the scope's tombstones (one whose erasure the log does not hold has no known time, and refuses) and the owed ledgers, and refuses when it cannot read them (`rewindErasureRefusal`), with the bookmark's time and the copy taken before the promote passed by the route (`bookmarkTakenAt`, `promoteCopy`); the scope object judges its own last erasure and owed flag on every call (`rewindCrossesErasure`), and while a rewind is armed it refuses an erasure, direct or owed, as `unavailable`, so the erasure stays owed and is tried on the rewound scope. The refusal names both ways out, and says when no copy from before the promote is held (`rewindErasureRefusalText`).
