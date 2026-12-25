---
'@substrat-run/kernel': patch
'@substrat-run/cli': patch
---

Source uploads (#4315), behind the switch that is off: redemption refuses a later step proved by anyone but the person who started the upload (an abort excepted), and `mintUpload` refuses a name whose renamed form would pass 255 bytes under the `rename` rule, before any session exists. `substrat push` refuses a `sourceReads` or `sourceWrites` entry naming a key no module declares, or a provider declared twice.
