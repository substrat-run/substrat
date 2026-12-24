---
'@substrat-run/adapter-cloudflare': patch
---

adapter-cloudflare: behind `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`, a first attempt the alarm's drain could not make no longer wakes the scope every minute: the wait doubles each time, from two minutes to an hour, until a drain runs through or a newer event is written (K-69, K-74).
