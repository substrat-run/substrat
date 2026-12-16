---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/model-emit': minor
'@substrat-run/model-view': minor
---

An export read can name a wanted type as a member of a contract (`ExportReadInput.offered`, D-89). The producer then releases it to an app bound to the scope for that contract, without the export's `readPermission`, and stamps each event with `offered`. A switched-off or unbound app gets what it always got. Nothing asks for it yet. `PERMISSIONS.md` lists the event members each offer releases, with the read key each skips, and refuses an offered event the module does not export. The release classifier reports events received through an offer separately from the permission keys a bound install holds.
