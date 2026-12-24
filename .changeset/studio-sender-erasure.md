---
'@substrat-run/engine-assistant': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/builder': patch
---

Staff can erase one person's messages from the builder studio's record: a dry run first counts them per project, then the erasure runs a bounded share at a time, is repeatable, and leaves an audit event naming who asked and never whom (`POST /builder-erasures`). engine-assistant gains the in-scope `senderMessages`, `unattributedMessages` and `eraseSenderMessages`, and the `assistant.sender-erased` event.
