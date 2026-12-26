---
'@substrat-run/app-client': patch
---

`abortSourceUpload` asks again while only the connection fails, as the clean-up of a cancelled upload does, and returns normally when its `timeoutMs` passes; the queue keeps a releasing item on `clearEnded()` and reads a non-finite `abortTimeoutMs` as the default (#4315).
