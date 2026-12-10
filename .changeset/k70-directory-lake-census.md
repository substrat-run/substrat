---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

K-70: a read-only census of the directory lake. `HostAdmin.directoryLakeCensus` reads the keys of the rows a prune of a data set to its window would delete, with the prune's verdict, and `GET /directory-lake/census` names each one the lake does not hold.
