---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

#4315 (rfc §25): `GET /tenants/:tenantId/connections/:id/folders` lists a connection's bound folders: each scope, when its folder was bound, its mode as it applies now (`read` after a new key) and when that mode was chosen, at most `SOURCE_BINDING_FOLDERS_MAX` (200) with the total. It never answers a folder's name or a binding option, reads the connection's stored state and whether its connector takes uploads (`takesUploads`, `connectionTakesUploads`: an upload and a signing presign on the serving version), listing none where it takes none, and is served only where uploads are on (`listSourceBindingFolders`, `sourceBindingFolders`).
