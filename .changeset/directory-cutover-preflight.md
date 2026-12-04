---
"@substrat-run/control-plane": patch
"@substrat-run/adapter-cloudflare": patch
---

Expose a staff-only read of the per-tenant directory cut-over gate. It reports whether a flip on is ready, blocked, already on, or draining without changing directory ownership. A skipped or truncated route comparison now blocks a flip on.
