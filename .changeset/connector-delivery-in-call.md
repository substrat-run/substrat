---
'@substrat-run/contracts': minor
'@substrat-run/connector-scrive': minor
'@substrat-run/control-plane': patch
---

A first-party dispatch can carry what the platform opened for it, the delivery half of a hop (D-73, #3377). Contracts' `connectorCallOpened` is an optional `opened` on a first-party dispatch: each sealed cell's value beside the cell it came from, and each attachment declared by id, filename, content type and length, its bytes beside the call in the order declared. Scrive serves a dispatch from it when handed no delivery doors, and `scriveDeliveryOpens` names what to open from the event and the ledger, so a redelivery opens nothing. The control plane opens them and carries them behind `CONNECTOR_DELIVERY_IN_CALL=scrive`, which no environment sets. Off, the delivery's doors are handed beside the call, as before.
