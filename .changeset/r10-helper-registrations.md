---
'@substrat-run/boundary-lint': patch
---

R10 now counts a call handed `app`, such as `door.mount(app)`, as a registration: one above the `invocationLog` mount is reported.
