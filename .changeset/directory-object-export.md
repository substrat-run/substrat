---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

A directory object (the registry and each tenant's) can export itself (D-78). With the control plane's export switch on, each object counts its own changes, a write arms its alarm, and the alarm writes the object's tables (not the lake's data sets) to the directory backup bucket once it changed, at most once a day by default, and to a copy outside the account where an S3-compatible destination is configured. An object in a jurisdiction is not exported until a destination for it is configured. Off by default; off, an object is unchanged. The kernel exports `DIRECTORY_LAKE_DATASETS`, the tables each lake data set reads.
