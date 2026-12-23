---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
---

A plugin built in the studio for one place is published only if the app still lets its builder build there: the app is asked again just before the publish. If it says no, or does not answer in five tries, nothing is published.
