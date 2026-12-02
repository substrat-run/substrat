---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/router': minor
---

The router asserts the client's coarse geo to the vertical (#3708): `x-substrat-geo-country` (ISO 3166-1 alpha-2), `x-substrat-geo-region` (ISO 3166-2) and `x-substrat-geo-continent`, read from `request.cf`, which a dispatched worker cannot read. Contracts gains `routedGeo`, `routedGeoHeaders` and `routedGeoFromHeaders`; adapter-cloudflare gains `cloudflareRoutedGeo`; vertical-host gains `readRoutedGeo`, trusted on `readRoutedNode`'s terms. No city, coordinates, postal code or network.
