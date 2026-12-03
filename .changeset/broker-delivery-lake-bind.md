---
"@substrat-run/control-plane-api": patch
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane": patch
---

The uploader can bind the delivery broker's delivery-events stream on every pushed app (#3472), behind the control plane's `BROKER_DELIVERY_LAKE_STREAM`, which is unset by default. The setting names the stream as `<stream id>@<schema identity>`. The uploader binds the stream only when that identity matches the schema the build ships (`brokerDeliveryLakeReadiness`, `BROKER_DELIVERY_STREAM_SCHEMA_ID`), so a stream made from an older schema binds nothing. A broker whose binding is absent or not a stream records none of its delivery events, as before.
