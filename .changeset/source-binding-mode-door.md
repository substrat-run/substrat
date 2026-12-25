---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

The tenant's door to choose read or read-write for a bound folder (#4315, source-item-presign.md §11 Q3 and Q4): `GET`/`PUT /tenants/:tenantId/connections/:id/bindings/:scopeId/mode` (`readSourceBindingMode`, `setSourceBindingMode`), served only where `SOURCE_ITEM_UPLOAD=on`. It writes the stored `vc:mode:<scopeId>` choice, refuses a provider that cannot upload (`source_presign_unsupported`), lets only the holder of a connection shared with the scope (D-99) allow uploads while anyone permitted may switch back to read, audits each change as a binding change with the new optional `mode` field and the person who asked (required), and on a switch back to read writes `read` first, then calls the `abortOpenUploads` seam. Contracts add `sourceBindingModeView` (with the folder uploads go to) and `sourceBindingModeChange`. The dashboard shows the choice on the connection's page, naming the folder and stating the overwrite window of a server without conditional writes, asks before switching back to read, changes it behind `dashboard:manage-integrations`, and reads a mode change in the audit log as that rather than as a bind.
