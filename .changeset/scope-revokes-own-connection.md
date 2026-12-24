---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane": patch
---

A scope can end its own connection (#4828): `requestConnectionRevoke(ctx, { connectionId })` in `@substrat-run/kernel` asks for it after the operation's own check. The drain takes the binding's landing key back, drops the binding, takes back every other key the connection holds on the scope, and revokes it, which deletes the sealed credential and the connector's state; the row and its audit entry stay without the credential. The revoke's audit row names the person who asked (`revokedBy`, a new optional argument of `HostAdmin.revokeConnection`) beside the relay actor. A binder that cannot unbind does not hold the revoke back: its key is taken back and the binding left is recorded as a failed binding change. Only a connection the scope owns is reached: the tenant's, another scope's and an unknown one are refused alike. A repeat answers revoked again. The app hears `connection.revoked` only once the directory reads the connection revoked, and `connection.revoke-refused` otherwise. Both adapters now refuse a connector-state write for a revoked connection, so a sweep still running when it was revoked leaves no state behind.
