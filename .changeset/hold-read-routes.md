---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that read one scope (`tables`, `tables/:table`, `query`, `history`, `migrations`, `database-size`, `bookmarks`, `effects`, `dead-letters`, `undrained-events`, `invocation`, `cause`, `facets`, `lifecycle-flow`, `operation-series`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.

A call to one of those routes keeps no replay record at the supervisor only when it is one of these reads: it changes nothing, so it is not spent once. Every other call, a GET that stamps a load or opens a capture included, is spent once. A GET that names no scope in its target is refused.

The statements of a staff read an app declares (`/internal/staff-read/:name`) are held to the platform's call of that route, like the reads above.
