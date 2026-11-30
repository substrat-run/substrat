---
'@substrat-run/connector-fortnox': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Fortnox runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runFortnoxCall`), opened by the company the connection is keyed on and the scope that owns it, and a stored connection's probe answers what the consent covers as a write of the connection's state, which the platform makes. Every Fortnox function is handed one connection instead of a `ScopeHost`: `bindFortnoxScope` takes a binding door, `sweepFortnoxLedger` and `pollFortnoxScope` the connection's door, `syncFortnoxScope`, `syncFortnoxSieFiles` and `syncFortnoxSupplierInvoices` the opened connection, `listFortnoxBindings`, `unbindFortnoxScope`, `fortnoxConnectionActivity` and `readFortnoxConsent` the connection's state, `probeFortnoxConnection` the credential and a `fetch`, and `fortnoxCredentialSummary` the stored credential. Bindings, cursors, holds, write-back tries, file ledgers, leases and the consent record keep their keys and shape. `@substrat-run/control-plane-api`'s keyed connector spec adds `probeWrites`, the prefix a probe may write, and a connection door's opener takes the scope that owns the connection.
