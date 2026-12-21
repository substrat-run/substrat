---
"@substrat-run/control-plane": patch
---

Production enforces bundle admission (D-84): staff admit a version only on the bytes digested at its push, a platform-built release is admitted on publish, and any other upload waits for staff to approve its exact bytes. A version with no digest cannot be approved and is pushed again; for a listed app that also holds at promote, upload and listing, while an already-admitted private version without a digest still passes those.
