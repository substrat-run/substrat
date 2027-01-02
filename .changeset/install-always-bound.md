---
'@substrat-run/control-plane-api': patch
---

A new install gets the version its script serves on its record in the same write that activates it, from the platform drain and the activate route (app installs and the console go through it), and stays `provisioning` where that fails. `POST /verticals/:slug/instances` answers `boundVersionId`, and `notBound` with the reason where no version is on record. An install archived before it was ever activated, with no version on record, is not restored: the unarchive route answers 409. An app install sent again after it was bound finishes on that version, whatever prod names by then. A child of a scope that is served per version has that version on its record before it is provisioned.
