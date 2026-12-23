---
'@substrat-run/console': patch
'@substrat-run/dashboard': patch
---

A retire that fails partway reads the app's scopes again, so the next try does not archive twice. Deleting an app archives it before its record goes, so an app bound in between keeps its record; releasing the bindings on an app whose scope cannot be read fails instead of reporting done; and a team delete logs every app it could not remove.
