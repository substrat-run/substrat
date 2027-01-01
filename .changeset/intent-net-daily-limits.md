---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

adapter-cloudflare: the tenant due index counts, per UTC day, the calls the intent drain's net makes and the notes that change its rows, each under a daily limit of its own (`defineTenantDueIndexDO({ scopeDueCallsPerDay, scopeDueWritesPerDay })`, default 10 000 each). `noteScope` answers `refused` past the writes limit, and the index then counts as incomplete until a whole walk has noted every scope again (`beginScopeDuePass`, `reserveScopeDueCalls`, `endScopeDuePass`, `completeScopeDue`). control-plane-api: `noteScopeDue` answers `refused` for such a note and does not remember it. `unreachedRowFate` no longer takes the row: an active scope of a selected app that gave no answer keeps its row when its version changed.
