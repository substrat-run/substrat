---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A person's call arriving through another app as a peer call may start a process (K-80, amending K-77): the run keeps that call's delegated keys and calling app, and every step runs under them again, so a step outside the keys, or one while the app is switched off, does not run.
