---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
---

A pasted connection credential is typed into a form the platform owns, so the app never holds it (#3374 decision (b), the write-only door, #3476). An operation calls `requestConnectCredential(ctx, { provider, fields })` from `@substrat-run/kernel` after its own check, and its worker sends the browser to `connectCredentialUrl` (re-exported from `@substrat-run/vertical-host`). The control plane's form probes and seals what the person types with the upsert relay's own core and answers with `connection.credential-stored` or `connection.credential-refused`. It runs behind a switch that is off by default (`CONNECT_CREDENTIAL_FORM=on`); off, the form stores nothing and each request is refused with its event. `openConnectCredentialForm`, `submitConnectCredentialForm` and `connectCredentialDrainHandler` are the control-plane-api half. vertical-host's `upsertConnection` deprecation note names the replacement.
