---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/cli': patch
'@substrat-run/builder': patch
---

A push warns when the app's code holds more than 60 MB of JavaScript heap once it is loaded, since Cloudflare may then refuse it for taking too long to start (error 10021). The platform measures it during the build, after garbage collection, so memory let go of while loading and `ArrayBuffer` bytes are not counted. The version is published all the same.
