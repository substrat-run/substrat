---
'@substrat-run/control-plane-api': patch
---

The wire walk and the readiness report keep a window's wire counts for five minutes per isolate (`wireCountsCache`), so a flip's passes do not each read the whole window from the log store; a failed read is not kept.
