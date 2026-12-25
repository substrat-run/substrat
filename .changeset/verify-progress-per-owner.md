---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

The directory comparison writes an owner's progress once, when its comparison finishes or when a pass ends with it unfinished, instead of after every table page: about 50 fewer directory rows written per owner per run.
