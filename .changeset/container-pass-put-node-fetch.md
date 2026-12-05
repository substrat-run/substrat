---
'@substrat-run/kernel': patch
---

A container pass's `files.put` lands its file when the pass runs hosted. The boot hands the pass the runtime's own `fetch`, which takes no `SizedByteStream`: Node sent `"[object Object]"` under the file's `content-length` and failed every upload with `TypeError: fetch failed`. The pass SDK now passes `env.fetch` through `fetchLikeOf`, as every other holder of a runtime `fetch` does, for the door and for `pass.fetch` alike.
