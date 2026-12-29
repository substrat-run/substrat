---
"@substrat-run/adapter-cloudflare": patch
---

A kick coalescer's pass can answer `gone`: its producer no longer exists, so the object deletes its alarm and everything it stored. A new kick starts the steps of a failing pass over, so it is served at the end of one window.
