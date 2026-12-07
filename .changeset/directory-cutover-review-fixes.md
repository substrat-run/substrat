---
'@substrat-run/adapter-cloudflare': patch
---

Directory split (behind switches that are off by default): a legacy-keyed mirror change no longer drops a newer parked change of the same row, and a cut-over tenant's connection-grant revoke that moves only the tuple keeps its admin row.
