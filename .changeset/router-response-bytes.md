---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/router': patch
'@substrat-run/dashboard': patch
---

The router records the size of each response it serves when it can tell without reading the body (a `Content-Length`, a range answer's `Content-Range` span, or 0 for a response with no body), and counts the rest as unknown. `ROUTER_REQUEST_POINT` gains `responseBytes` and `responseSize`, with the codes in `RESPONSE_SIZE`; datapoints written before read as unrecorded. The tenant metrics read returns `responseBytes`, `sizedRequests` and `unsizedRequests`, and an app's traffic table in the dashboard shows the bytes served beside its requests, with the count of unknown size beneath.
