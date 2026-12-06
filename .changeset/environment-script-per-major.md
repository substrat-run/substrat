---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': patch
'@substrat-run/control-plane': patch
---

A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
