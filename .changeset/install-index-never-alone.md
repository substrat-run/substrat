---
'@substrat-run/adapter-cloudflare': patch
---

K-68: where `DIRECTORY_INSTALL_INDEX_READS` is on, one app's reads (its scope list, the scope types its installs hold, and a promote's count of what they last reconciled) answer what the app's install index or the directory's copy holds, never the index alone, so an install the index has not heard of yet is still seen by a promote's gates and by every walk over the app's installs. A difference is logged as counts only.
