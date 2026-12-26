---
'@substrat-run/vertical-host': patch
---

`mountSourceUpload` checks the person before it reads the body and stops a body with no declared length at the cap; both source routes answer a platform that could not be reached as `503 unavailable` with fixed wording, not the raw error (#4315).
