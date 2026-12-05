---
'@substrat-run/adapter-cloudflare': minor
---

`CloudflareScopeHost` takes `projectsVerticals`, the verticals whose scopes its scope namespace serves. With it set, a permission projection (the fan-out after a tenant-level write, and the push on provision and unarchive) skips a scope of any other vertical, which keeps reading its permissions from the directory. Unset, every scope the directory lists is projected into, as before.
