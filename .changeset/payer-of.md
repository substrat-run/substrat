---
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

`payerOf` and `payerSql` say which tenant pays for a tenant: the root of its provisioning chain (D-80). `provision-tenant` refuses a provisioner already `PAYER_ANCESTORS_MAX` (3) levels deep.
