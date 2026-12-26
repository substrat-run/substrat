---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

The daily directory copy counts each table's rows and stored bytes while it writes its pages, keeps them in its manifest, and `GET /directory/backups/reference` shows the newest copy's sizes, each marked as read from the snapshot or by reference.
