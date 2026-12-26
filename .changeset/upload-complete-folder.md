---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/app-client': patch
---

An upload completes only into the folder it was started for, checked at completion: a `complete` proof may carry the folder (`directory`, `name`) the app derives now, and the platform refuses with `source_upload_folder_changed`, before the storage is asked and with the session left open, unless it is the folder the upload was started for. A key the binding's root no longer holds is refused the same way. No folder named behaves as before.
