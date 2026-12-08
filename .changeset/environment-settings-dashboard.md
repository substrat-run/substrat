---
'@substrat-run/dashboard': patch
---

A named environment's Settings tab sets its own settings (D-83, #3530): each declared setting it can hold is listed with production's value beside it, **Save** gives the environment its own value and **Follow production** stops it. Secrets and model settings stay production's.
