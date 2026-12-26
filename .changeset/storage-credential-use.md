---
'@substrat-run/control-plane-api': patch
---

A credential refusal the storage's error body names, at the start or the completion of a multipart upload, is recorded as a failed use of the connection with a fixed text, as a refused credential's status already was, so it no longer notes a connection in error as healthy. The answer to the caller is unchanged.
