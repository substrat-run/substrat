---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

A scope carried onto another script (a push to a preview, `scope bind`, adopt-serving, rebind) keeps its attachment text: the platform reads it from the source after the copy's last batch and takes it on the destination after the load (`/internal/attachment-text`), instead of the load queueing one extraction per attachment and leaving the text `pending` and out of search until a job driver has re-read every file. A row is trusted only for an attachment holding the same sha256; every other attachment is queued again, a source or destination without the route falls back to the old behaviour, and a store loaded or written meanwhile refuses the carry. Also fixes `carriesAttachmentText` being ignored by a load run in one transaction.
