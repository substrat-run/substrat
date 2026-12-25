---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
---
Registering an app refuses a slug whose Cloudflare script names another slug, registered now or before, already derives, so every script name belongs to one app.
