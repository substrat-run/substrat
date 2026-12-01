---
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

Let a tenant's alarm heal a platform hostname left off `active`, behind `HOSTNAME_HEAL_OWNER=tenant` (off by default, and apart from `HOSTNAME_OWNER`). A status write that leaves one off `active` makes the heal due on the tenant's object, and the scheduled pass's hostname reconcile only hands over the platform hostnames it finds owed one.
