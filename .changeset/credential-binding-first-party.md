---
"@substrat-run/kernel": minor
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/console": patch
---

D-81 for the first-party connectors (#3640): `credentialBoundFetch` can observe instead of refusing (`enforce: false`, `onViolation`), sending every request as it would be sent without it. The control plane holds every `fetch` it hands a first-party connector beside a connection's credential to that connector's declared hosts, observing by default and refusing for the providers named in `CREDENTIAL_BINDING_ENFORCE`. A connection's credential hosts are a read (`GET /tenants/:tenantId/connections/:id/credential-hosts`, `connectionCredentialHosts`) the console shows on an opened connection, and `GET /connectors/unbound-credentials` names the running versions whose vertical-defined connectors bind a secret to no host.
