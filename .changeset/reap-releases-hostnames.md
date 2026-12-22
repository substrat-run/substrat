---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Reaping a tenant, or an app past its retention, releases its hostnames and custom domains. They stayed `active` in the directory.
