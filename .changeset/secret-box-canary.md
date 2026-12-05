---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

Add an opt-in SecretBox canary (`secretBoxCanary`: `fresh-only` or `adopt-oldest`, off by default): every seal first proves the host's key is the directory's, so a wrong key refuses as no key does instead of writing what the right key cannot open.
