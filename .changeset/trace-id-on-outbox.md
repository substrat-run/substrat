---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane': patch
---

Every event records the W3C trace id of the call that emitted it: a `trace_id` column on the outbox, stamped by both scope hosts from `InvokeOptions.traceId` or the request now running, lifted onto the drained event as `traceId`. The events lake writes it once its stream is recreated with the new schema and the control plane's `LAKE_EVENTS_TRACE_ID` is on (off by default). The control plane names the delivery broker's Analytics Engine dataset in each environment.
