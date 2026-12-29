---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
---

`@substrat-run/kernel/alarm` exports `runAlarm` and `setAlarmAfterRunning`: a next alarm is always set later than the one running. A set goes to at least 1 ms after now, and one made while an alarm handler runs to at least 1 ms after the time that handler runs for. The scope's alarm, its supervisor's, the directory's, the delivery broker's and its supervisor's, the install index's, the copy job's, the kick coalescer's and the tenant due work's are set through it; the scope's request path, its supervisor's settle for a scope served as a facet, and a kick coalescer's kick set a due time exactly while no alarm of that object runs.
