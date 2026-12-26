---
'@substrat-run/kernel': patch
---

A streamed upload's body is read in larger pieces where the runtime has a BYOB reader with `readAtLeast` (workerd's), before it is hashed and handed on, and one chunk at a time as before everywhere else. The same hash, the same refusal of a body that ends short or runs long, and a cancel still stops the source; a body of gigabytes now costs a fraction of the CPU it did.
