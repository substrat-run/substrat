---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/builder': patch
'@substrat-run/control-plane': patch
---

Staff can backfill the builder-studio projects removed before a removal marked them for deletion (`POST /builder-studio/removed-projects/backfill`): a dry run by default, a project marked only when no studio workspace of its team still lists it, its 30 days counted from the run, and each page written to the admin log (`backfillStudioRemovedProjects`). Staff drop a mark made by mistake with `POST /builder-studio/removed-projects/:projectId/keep` (`keepStudioRemovedProject` on the admin log), and the daily purge asks the team's agent and every admitted scope's again before it deletes. `HostAdmin.studioAdmittedScopes` lists a tenant's scopes with a studio admission on record, and `ControlPlaneClient.studioAdmittedScopes` reads them.
