---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Exporting an app reads it in pages, so exporting a large app no longer restarts it. An app's export file holds at most 32 MiB of data and a tenant's 64 MiB; past that it is refused and the app is backed up instead. A promote that is live but could not take an installed app's safety copy says so, instead of saying the new code failed to go live.
