---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

The uploader can give a listed app's script its own lake writer's bindings (K-74): the outbox stream, the control plane's sealer with the app in its props, and the row shape (`lakeWriter` on the uploader; `OUTBOX_LAKE_BINDING`, `OUTBOX_LAKE_TRACE_ID_BINDING`). Off unless `DELIVERY_BROKER_LAKE_WRITER_APPS` names an app.
