---
'@substrat-run/dashboard': patch
---

An app's Deployments tab shows the version the app runs, not the version its scope is bound to. After `prod` moved back to an older version, the tab read the stale pointer as running and offered the older `prod` as "Update this app". It now shows what the serving script runs, offers no update, and offers the newer admitted version as a promotion.
