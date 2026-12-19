---
'@substrat-run/control-plane-api': patch
---

A promote whose upload Cloudflare refuses because the app takes too long to start (error 10021) is tried again up to two times, after 2 and 5 seconds; only the upload is repeated, and each refusal stays in the failure record. The app's owner is told that the app starts too slowly and how to make it start faster.
