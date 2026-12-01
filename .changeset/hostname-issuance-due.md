---
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Let a tenant's alarm take a custom domain's issuance steps, behind `HOSTNAME_OWNER=tenant` (off by default). A bind or a verify that leaves a domain owed a step makes it due a minute on, the alarm polls it each quarter hour until it is active or failed, and the scheduled pass only hands over what it finds owed.
