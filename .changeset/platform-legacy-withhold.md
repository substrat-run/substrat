---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

K-58 step 7: `platformSignedFetch` takes a `withhold` answer per call; when it answers true the call goes on the envelope alone, without the shared platform credential, and one that cannot be signed is refused. The control plane's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) answers it for the scripts of an app it names that hold a platform value of their own.
