---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

The staff cost-rollup read pages instead of clipping: `GET /meters/cloudflare-costs` answers a `nextCursor` when the window holds more rows than one page, and takes it back as `cursor`, so a window is read whole even when a single day exceeds a page. `readAllCloudflareCosts` on the staff client walks the pages. `CostDayFilter.after`, `costDayKeyOf` and `costDayKeyAfter` are new in the kernel.
