---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

An emitted event type can declare how it is delivered (`events.emits[].delivery`: an ordering key, a time to live, whether a repeat is safe), and a scope's handoff carries it to the delivery broker on both hosts. A message past its time to live goes to dead letter and is not resent. Each vertical's events and their delivery policy are generated into an AsyncAPI document.
