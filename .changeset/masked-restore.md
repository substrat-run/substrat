---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane-client': patch
'@substrat-run/cli': patch
'@substrat-run/contract-tests': patch
---

A masked export keeps ids as they are, the ids inside references included (an app that uses an address as an id shows it in a masked file), says that it is masked, and is refused when restored over a live app; a backup taken of a copy loaded from such a file is refused there too; the restore's admin row says what was loaded and whether it was masked. An install in another deployment of the platform is a live app: a masked file goes into a preview of it.
