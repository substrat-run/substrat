---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

A tenant's due-work object writes nothing when the pass hands over work it already holds unchanged: a row whose next time and attempts stay as they were is not re-put (unless its run is in flight, when the handoff still moves its generation), and an earliest the tenant due index already holds is confirmed with a read (`note(…, unchangedSince)`, answered `unchanged`) instead of rewritten. An index that lost the row, or holds a newer note, is written again as before.
