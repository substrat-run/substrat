---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

With bundle admission enforced, a published version's admission rests on how it was made (owner decision 2026-12-21): a release the platform built from a source revision is admitted, listed app or not, and may serve a listed app's prod; any other release waits for staff to approve its exact bytes, whoever owns the app, and a version with no digest of its bytes is admitted by nobody. `publishedAdmission`, `versionAdmissionBasis` and `PLATFORM_BUILD_ADMISSION_NOTE` are new in contracts. With the switch off nothing changes.
