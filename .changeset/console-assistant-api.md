---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/docs': patch
---

The control plane can answer a question from staff about the fleet (`POST /assistant/ask`, `GET /assistant/status`): a model the host injects reads a closed list of reads, field by field, as the person asking. Off unless the host offers one. Each question leaves an `assistantAsk` access-log row, without its words, before the model is asked. In `assistant-turn`, a refused or failed read no longer counts as a source. The label of a read shows `20+` for a page that more may follow.
