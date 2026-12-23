---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

D-84: bundle admission is the only path; the `bundleAdmission` option and `BUNDLE_ADMISSION` are removed. A release the platform built is admitted on publish, any other version waits for staff to approve its exact bytes, a version with no digest is admitted by nobody, and an upload whose bytes read back differ from those stored at its push is refused.
