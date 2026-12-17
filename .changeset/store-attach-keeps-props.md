---
'@substrat-run/control-plane-api': patch
---

A store attached to a script no longer leaves the script's doors naming no app: when writing its settings back would drop a door's props, nothing is written, and the store reaches the script by uploading it again from its stored modules.
