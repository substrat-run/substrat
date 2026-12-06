---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).
