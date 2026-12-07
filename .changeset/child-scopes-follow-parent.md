---
"@substrat-run/control-plane-api": minor
---

A child scope follows its parent onto another script, behind `childScopesFollow` (off by default; `CHILD_SCOPES_FOLLOW=on` on the control plane): a child is born on its parent's script and version, moves after its parent onto the newest major (`adopt-major`) and onto an environment's own script, and is never moved between majors alone (K-64).
