---
'@substrat-run/control-plane-api': minor
---

A child scope always follows its parent onto another script (K-64): the `childScopesFollow` option and `childFollowsParent` on the provision-child drain are gone, and so is the control plane's `CHILD_SCOPES_FOLLOW`. A control plane that did not set them starts to place a new child on its parent's script, to move a parent's live children after it, and to refuse a child asked to move between majors alone.

`POST /tenants/:tenantId/scopes/:scopeId/adopt-major` refuses (409, nothing moved) while a child is provisioning or suspended, and names the child. It also refuses while the scope or a child that follows it lives in a facet, or is registered to move into one, and the newest major has no supervisor class: the refusal a promote and an environment's serve already give. A reaped or archived child holds nothing.
