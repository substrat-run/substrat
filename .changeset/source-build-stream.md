---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

`sourceBuildStream` (`SOURCE_BUILD_STREAM=on`): a source deploy's body is passed to the builder as the builder reads it, so the control plane no longer holds the snapshot; the builder alone validates the snapshot. Off by default.
