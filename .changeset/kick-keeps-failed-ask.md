---
'@substrat-run/adapter-cloudflare': patch
---

A kick coalescer whose pass throws keeps what that pass was asked for and tries it again after a window that doubles with each failure in a row (up to 15 minutes), instead of losing it until the next sweep.
