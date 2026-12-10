---
"@substrat-run/router": patch
---

A call the router makes into an app (an app-to-app call, a connector call, a broker message, a store proof check) is sent once more when the app's scope was still starting and its entry could not verify the call.
