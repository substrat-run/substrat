---
'@substrat-run/control-plane-api': patch
---

`GET /observability/tenant-metrics` answers again. Its response-bytes sum gave Analytics Engine an `if()` with a double and an integer branch, which is refused with a 422, so the whole read failed. The public-reads query had the same mix.
