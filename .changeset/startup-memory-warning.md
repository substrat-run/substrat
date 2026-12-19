---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/cli': patch
'@substrat-run/builder': patch
---

A push warns when the app allocates more than 60 MB while it starts, since Cloudflare may then refuse it for taking too long to start (error 10021). The platform measures it during the build. The version is published all the same.
