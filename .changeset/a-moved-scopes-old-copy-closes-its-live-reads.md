---
'@substrat-run/adapter-cloudflare': patch
---

A moved scope's old copy closes its open live connections once the move's seal is written, not before it, and leaves them open when the wipe is refused.
