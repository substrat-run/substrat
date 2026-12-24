---
'@substrat-run/contracts': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

The owner seat the platform relays keeps `addressReserved`, and the dashboard's Visit opens an app whose seat is unclaimed, unreserved and past its first-sign-in window through a freshly minted claim link, so an owner or admin opening an older app is seated instead of meeting a 401.
