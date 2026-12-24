---
'@substrat-run/adapter-cloudflare': patch
---

A scope's rollback out of a facet loads the object form in bounded steps, as a move loads the facet, so a rollback's load no longer has to fit in one request. The object form serves nothing until the last step while the facet keeps serving the scope; the platform's rollback records its copy at every boundary, so the next rollback continues one whose run stopped; and a copy a rollback leaves in the object form is wiped by its failure, an erasure and a deletion. Behind the move switch, which is off everywhere.
