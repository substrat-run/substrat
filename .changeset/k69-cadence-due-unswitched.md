---
'@substrat-run/control-plane': patch
'@substrat-run/adapter-cloudflare': patch
---

K-69: every script the hosted uploader uploads or serves is bound `SUBSTRAT_CADENCE_DUE=alarm`, so a schedule with a fixed cadence runs from its scope's own alarm with no setting. The `VERTICAL_CADENCE_DUE` switch, on in production since 12 December with no rollback, is no longer read. A script uploaded before keeps its bindings until its app is pushed or served again.
