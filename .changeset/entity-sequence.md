---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

Every event carries its place in its entity's own stream: `entitySeq`, the count of the entity's events up to and including it, on the envelope and in `readHistory` and `readScopeHistory`. It counts every event about the entity, so a jump means a missing event only to a reader that receives all of them. It is kept through an erasure and a prune. Events written before this release have none.
