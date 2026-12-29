---
'@substrat-run/connector-stripe': patch
---

A Checkout Session whose opening was never answered, and that then only expired, lands nothing once its reference is held by another checkout. File payments by `checkoutId`, not by `reference` alone: one reference may be charged through more than one checkout.
