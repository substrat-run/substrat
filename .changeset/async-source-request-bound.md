---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A push that asks for its build to be accepted (`substrat push --async-build`) and sends its snapshot last is read whole, and accepted when its source is within 8 MiB, up to 17 MiB as sent (`ACCEPTED_SOURCE_REQUEST_BYTES_MAX`). It used to be accepted only up to 8 MiB as sent, so a source just under 8 MiB, with its paths and JSON framing on top, built while the push waited. A larger request still streams to the builder unread.
