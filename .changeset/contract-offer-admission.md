---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/model-emit': minor
---

A module manifest can declare the contracts it `offers`, each with the operations serving it and the keys they check (`offersDeclaredBy` reads them off the model). `PERMISSIONS.md` renders them in an "Offered to bound installs" section. Both scope hosts' peer doors admit an install a tenant bound for an offered contract (a `bound:<contract>` marker naming that install, `boundMarker`) to that contract's operations alone, and the checker lets it hold only the keys an offer opens. Nothing seats a marker yet.
