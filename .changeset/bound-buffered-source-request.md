---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A push whose client does not send its snapshot last (`x-substrat-snapshot: last`, a CLI older than 0.85.2) is read whole only up to 24 MiB (`BUFFERED_SOURCE_REQUEST_BYTES_MAX`). A larger one is refused with 413 and a problem document telling its caller to upgrade the CLI, which streams the snapshot to the builder: by its declared length before any of it is read, and by counting as it is read when it declares none. Such a push of about 35 MB used to exhaust the control plane's memory (Cloudflare 1102) instead.
