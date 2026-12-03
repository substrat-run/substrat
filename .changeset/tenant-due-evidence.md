---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

Keep the evidence the reserve's retirement waits on (K-69's safety net, #3540). The tenant due index object now keeps 90 days of what the scheduled pass's coverage readings and the nudge reported (`record`, `evidence`; `coverageEvidence` and `nudgeEvidence` turn a report into a record): a tally per UTC day and source, and the tenants each named, up to 100 a day per source. With `TENANT_DUE_INDEX_NOTES=on` (off by default) the control plane records each reading beside its log line, and staff read the range at `GET /tenant-due/evidence?since=&until=` (the staff client's `readTenantDueEvidence`), which answers 501 where no index is bound. It records and reads only; the reserve pass is unchanged.
