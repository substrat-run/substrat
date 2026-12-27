---
'@substrat-run/elements': patch
---

`<sub-attachments>`: every upload is told to the app however it ends — `sub-attachment-uploaded` and the new `sub-attachment-failed` carry the file's name (and the reason) and the `source` it was added under, so a file added before the element was bound to another record still reaches the app. A retry after a lost reply reads the list first and does not send a file the list already holds a record of with the same `sha256`.
