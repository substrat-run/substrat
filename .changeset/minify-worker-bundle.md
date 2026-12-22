---
"@substrat-run/cli": minor
---

`substrat push` now minifies the worker bundle it builds, so the app holds less JavaScript heap once it is loaded (one deployed worker saved about 7 MB) and sits further from Cloudflare's startup limit (error 10021). The startup-memory warning measures the minified bundle. Function and class names are kept, so stack traces still read. A hand-authored `wrangler.jsonc` that sets `minify: false` is honoured.
