---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
---

A platform-owned app's installs are copied before a release that changes their database, in every team, up to 20 a promote and inside one request's budget of time and pages (K-79, amended). Copies that run out of it part way are counted with the installs that get none. Past that, and for a listed app's installs or an earlier major's, which get no copy, such a release is refused (`pre_promote_no_copy`, counts only) until a person acknowledges how many installs in how many teams go without one: `acknowledge.noCopy`, `substrat promote --no-copy <installs>:<teams>`. It needs a current review, is taken only from a person's sign-in, asks again when a count grows, and the answer (`noCopyTaken`) and the audit row record it.
