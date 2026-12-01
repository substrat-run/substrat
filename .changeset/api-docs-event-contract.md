---
"@substrat-run/kernel": minor
"@substrat-run/vertical-host": minor
"@substrat-run/model-emit": minor
"create-substrat": patch
"@substrat-run/dashboard": patch
---

An app's `/api/docs` shows its event contract beside its HTTP API (#3691). `mountOperations(…, { docs: { modules } })` serves the AsyncAPI 3 document of what those modules send and receive at `/api/asyncapi.json`, behind the same sign-in as `/api/openapi.json`, and the page offers both as one Scalar reference with a switch between **HTTP API** and **Events**: channels, send and receive operations, and each message's payload schema. The kernel exports `deliveryContractOf` and `declaredPayloadsOf`, the functions the checked-in `asyncapi.json` is written with, so the served document is the same contract. The generated entry passes the modules its host registers, so an app on one gets the events section with no route or Scalar setup of its own; the scaffold's entry is re-emitted with it. An app with no event contract renders its HTTP reference alone, as before. The dashboard's OpenAPI URL now names `/api/openapi.json`, where the platform serves the document.
