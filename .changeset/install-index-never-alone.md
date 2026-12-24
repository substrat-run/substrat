---
'@substrat-run/adapter-cloudflare': patch
---

K-68: where `DIRECTORY_INSTALL_INDEX_READS` is on, one app's reads (its scope list, the scope types its installs hold, and a promote's count of what they last reconciled) are answered by the directory's copy while it is kept, and the app's install index is read beside it in shadow. An install the index has not heard of yet is not hidden, and a stale index row (an install moved, removed or deleted) reaches no promote gate or walk. The difference is logged as counts only, at most once a minute per read.
