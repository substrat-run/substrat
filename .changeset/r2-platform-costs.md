---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
---

R2 joins the platform's Cloudflare costs (#3316): each bucket's peak stored bytes and its class A and B operations per day, a tenant's own file bucket charged to that tenant and every other bucket to the platform, at list price before the free tier, with R2 Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15. Measured only: no tenant's price, allowance or gate counts it. A day whose R2 read failed, or was read before R2 was, shows R2 as not read, never as $0, and the daily pass reads its R2 again while Cloudflare still answers for it (31 days). The console shows it in the cost chart by dimension and beside the script fee.
