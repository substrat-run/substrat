---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/builder": patch
---

A pushed source snapshot names the files the platform's builder already holds by their SHA-256 instead of carrying them (#4196). The builder's image keeps its own checkout by content and lists it at `GET /source-builds/held-files`, behind the builder's `SOURCE_HELD_FILES` switch, off by default; `substrat push` asks for a snapshot of 2 MiB or more and sends the rest inline, and sends every file inline to a platform that lists none or no longer holds one it named.
