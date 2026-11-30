---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

Child scopes on the pure host (#2995, K-64): a `provision-child` intent writes a scope's parent link, `getChildScope` lets a parent's host code call a child as a person, archiving or reaping a parent takes its children with it, and the Durable Object host refuses a parent link until it keeps one.
