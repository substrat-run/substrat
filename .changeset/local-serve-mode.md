---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': minor
---

A local `substrat serve` with a supervised broker sets its local-serve marker (`LOCAL_SERVE_MARKER_VAR`), and a scope supervisor holding the local platform credential reads it as a standalone script's evidence only with no control plane configured and the dev node pinned (`localServeStandalone`). Serve refuses a project that sets the marker itself.
