---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A trace read can take a trace's events from the lake by the trace id each carries (`traceEvents: 'lake'`), beside the invocations its log lines name, so a trace past Workers Logs' retention still finds its events. The control plane turns it on with `LAKE_EVENTS_TRACE_ID=on`, the setting that writes the column; off by default.
