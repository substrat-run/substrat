---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

K-68: behind `DIRECTORY_ROUTE_READS` (off unless set), the router's miss read for a tenant cut over with every table it joins is compared with that tenant's object (`compare`) or answered by it (`object`). The version and serving policy come from the registry's rows, a residency-pinned name is answered too, and a tenant that is not cut over is answered by the directory's copy in every mode. Under `compare` the comparison runs after the answer, bounded; under `object` the object is given 500 ms, and past that, or on an error, the copy answers.
