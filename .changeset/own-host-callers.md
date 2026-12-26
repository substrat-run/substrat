---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-auth": patch
"@substrat-run/dashboard": patch
---

An app's own code that revokes a capability or re-drives an executor delivery on its own host now has a host method of its own (`revokeOwnCapabilityLocal`, `retryOwnExecutorDeliveryLocal`), separate from the platform's routes. The owner-claim link and the dashboard's membership re-drive use them.
