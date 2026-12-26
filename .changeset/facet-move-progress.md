---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
---

A scope move's state read says how far a move under way has come: its phase (waiting, copying, loading, checking, sealed), the try and the copy within it, the pages, change batches and load steps done, when it last read the scope and when the scope last emitted an event. It reads only what the move and the scope keep anyway.
