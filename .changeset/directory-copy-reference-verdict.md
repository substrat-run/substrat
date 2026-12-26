---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/adapter-cloudflare': minor
---

A directory copy that reads tables by reference carries a verdict (each table's rows at the copy's instant against the rows it holds), a copy missing a referred row is refused rather than stored, and staff read the last copy's verdict and the faults filed against it at `GET /directory/backups/reference`.
