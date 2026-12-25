---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

The tenant's door to choose read or read-write for a bound folder (#4315, source-item-presign.md §11 Q3 and Q4): `GET`/`PUT /tenants/:tenantId/connections/:id/bindings/:scopeId/mode` (`readSourceBindingMode`, `setSourceBindingMode`), served only where `SOURCE_ITEM_UPLOAD=on`. It writes the stored `vc:mode:<scopeId>` choice, refuses a provider that cannot upload (`source_presign_unsupported`), audits each change as a binding change with the new optional `mode` field, and calls the `abortOpenUploads` seam before a switch back to read. Contracts add `sourceBindingModeView` and `sourceBindingModeChange`. The dashboard shows the choice on the connection's page, with the overwrite window of a server without conditional writes stated, and changes it behind `dashboard:manage-integrations`.
