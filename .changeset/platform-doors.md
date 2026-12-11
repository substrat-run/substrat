---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/router": patch
"@substrat-run/social-relay": patch
---

The platform's own workers can call each other over a binding that names the caller, with no shared credential. `SocialRelayOptions` takes a `door`, and `platformSecret` is optional.
