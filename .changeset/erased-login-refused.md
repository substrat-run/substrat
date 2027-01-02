---
'@substrat-run/vertical-auth': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
---

The identity directory refuses a login for a person erased in the scope, whether a row is added or changed and whatever writes it. It adds two triggers, `identity_person_erased` and `identity_person_erased_moved`, to the directory's store. An app gets them when it is next pushed. They stay in the store when an app goes back to an older version, where signing in or accepting an invite as an erased person is then an error instead of no access.

Erasing somebody who was given an app's owner seat and had not claimed it closes the seat, so nobody can claim it; hand the app to a new owner as usual. A seat left open by an erasure before this stays open until the person is erased again or the app's sign-in records move. A sign-in through the app that owns the people stops at once, with nothing written, where the person was erased while it ran. Seating a preview's sample people gives no role to one who is erased there.
