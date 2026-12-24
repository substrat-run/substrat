---
'@substrat-run/engine-assistant': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/builder': patch
---

Staff can erase one person's words from the builder studio: their messages in the studio's record, and their entries and automatic chat titles in the team agents' chat histories. A dry run first counts them per project, then the erasure runs a bounded share at a time and is repeatable (`POST /builder-erasures`). Every run writes an `eraseBuilderSender` admin-log row with counts only (`HostAdmin.recordBuilderSenderErasure`, contracts' `builderSenderErasureAudit`). engine-assistant gains the in-scope `senderMessages`, `unattributedMessages` and `eraseSenderMessages`, and the `assistant.sender-erased` event.
