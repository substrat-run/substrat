---
'@substrat-run/control-plane': patch
---

A WooCommerce or Shopify record too large for a whole pass no longer stops a store's sync for good: it is listed as skipped after three passes, the records after it land, and its hourly retry no longer keeps the delete check from starting.
