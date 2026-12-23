---
'@substrat-run/cli': patch
---

`substrat push` holds the 48 MiB source limit to what it sends: files the platform's builder already holds no longer count, so an app in the platform's own workspace is not refused as the platform's packages grow.
