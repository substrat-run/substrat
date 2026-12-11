---
"@substrat-run/control-plane-api": patch
---

A promote made right after its push no longer fails with "WfP content read failed (404)": the read of the version's stored bundle is tried again for up to 90 seconds while Cloudflare settles the script the push just wrote.
