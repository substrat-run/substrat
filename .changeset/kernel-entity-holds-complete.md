---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

Entity holds complete (Track C): a process declares `holds` for entities beyond the one it addresses and `admits` for the writes its lifecycle allows while it waits (`admittedIn`), and an operation addressing a held entity is refused when it changes rows without emitting.
