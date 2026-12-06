---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

The rest of the lifecycle heal and the storage gauge can run from a tenant's own alarm (K-69, #3540). With a lifecycle retry owner, a hold its deployment has not acknowledged is handed to the owner, due now, like every other delivery the heal finds, so the heal delivers nothing itself. The storage-gauge phase takes an `owner`: it selects the scopes due as before and hands them over instead of reading them, and `takeScopeStorageReading` reads and records one scope as the phase would (`readScopeStorage`). The tenant due-work object gains a `gauge` kind. Both stay off until the control plane's switches are set.
