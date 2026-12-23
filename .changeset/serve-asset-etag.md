---
'@substrat-run/cli': patch
---

`substrat serve` no longer keeps a browser on the previous build of a rebuilt file: static assets are answered with no `ETag` and `Cache-Control: no-store` (#4636).
