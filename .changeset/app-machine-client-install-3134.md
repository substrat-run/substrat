---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

An app that declares `substrat.issuerScopes` gets its machine client at its own team auth-server, registered the way its sign-in client is: at install, on an Identity change and from the Apps list for installs that came before. The control plane reads the scopes from the version the app runs and the issuer from the app's recorded sign-in (an auth-server of the app's own team only), and delivers the client id and secret to the app alone, as `substrat:machine`. No answer carries the secret. A repeat keeps the same client and secret, a declaration that is dropped removes the client, and deleting the app or moving its Identity removes it at the issuer it leaves. New tenant routes: `POST` and `DELETE /tenants/:tenantId/scopes/:scopeId/machine-client`.
