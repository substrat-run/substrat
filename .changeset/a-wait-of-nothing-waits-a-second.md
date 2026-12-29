---
'@substrat-run/kernel': patch
---

A receiver that asks the delivery broker to wait (`DeliveryFailure`'s `waitMs`) is asked again after a second at the soonest, also when it names less. `BrokerTiming` gains the required field `minSlowDownMs`: code that writes out a whole `BrokerTiming` must add it; the `timing` options stay partial.
