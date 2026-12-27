---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
---

An archive retention window of `0` days reads as no window, in the sweep and in the directory that arms the reap alike (`scopeRetentionDays`), as the sweep takes no copy.

A retention window now reads only whole decimal digits within what a date holds (`retentionWindowDays`): `0x1e`, `1e1`, `+5`, `1.0` and a value past ten thousand years are no window, for the archive, tenant, backup and access-log windows alike. `0` keeps its meaning for the tenant, backup and access-log windows.
