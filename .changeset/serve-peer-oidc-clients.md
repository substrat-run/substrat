---
'@substrat-run/cli': patch
---

`substrat serve --peer`: each served app signs in at the local issuer as an OIDC client of its own, named by its slug, and is told the issuer is shared, so a bearer minted for one app is refused by another and the person contract can tell the apps apart. A project served alone keeps `substrat-local` and its bearer path.
