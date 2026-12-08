---
'@substrat-run/contracts': minor
'@substrat-run/cli': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
---

A push's snapshot no longer passes through the control plane's memory. `substrat push` writes the snapshot as the request's last key and says so (`x-substrat-snapshot: last`). The control plane then reads and judges only the fields before it, and streams the rest on to the builder, refusing the request as it streams if it leaves that shape: a key twice, a key after the snapshot, anything after the closing brace, or more than `SOURCE_REQUEST_BYTES_MAX` bytes. The builder refuses a request whose fields differ from the ones the control plane judged. A push of about 35 MB failed with Cloudflare error 1102 because the control plane held its snapshot as text and parsed at once. A CLI that does not send the header is read whole, as before. `@substrat-run/contracts` adds `sourceBuildScalars`, `sameSourceBuildScalars`, the header constants, `SOURCE_REQUEST_BYTES_MAX` and the optional `SourceBuildService.buildStream`.
