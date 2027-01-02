---
'@substrat-run/vertical-auth': minor
---

The identity directory refuses a login for a person erased in the scope, whether a row is added or changed and whatever writes it. It adds two triggers, `identity_person_erased` and `identity_person_erased_moved`, to the directory's store. They stay in the store when an app goes back to an older version, where signing in or accepting an invite as an erased person is then an error instead of no access.
