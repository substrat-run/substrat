---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

D-81: a serve can refuse a version whose vertical-defined connector holds a secret field naming no host, pushed before a push refused one. With `unboundCredentialServe: 'refuse'` (the control plane's `UNBOUND_CREDENTIAL_SERVE=refuse`), a promote refuses it before anything moves, its in-place upload refuses it again, and so does an environment's serve, each a `conflict` with reason `credential_unbound` naming every connector and field. Off by default: such a version is served as before. New exports `unboundCredentialRefusal` and `CREDENTIAL_UNBOUND_REASON`.
