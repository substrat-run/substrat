---
"@substrat-run/cli": patch
---

`substrat push` refuses an app whose `@substrat-run/platform-host` is a newer release than its own `@substrat-run/adapter-cloudflare`, and names the package to raise.
