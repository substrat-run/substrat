---
'@substrat-run/contracts': minor
'@substrat-run/model-providers': minor
'@substrat-run/contract-tests': patch
---

The model gate's vocabulary (`model-gate.ts`: the embedding request, the caller's props and claim, the answer and its refusals) and a `text-byte` model-usage unit for the bytes of text sent to an embedding model that reports no token count (D-101, D-102). A `text-byte` line comes from the model gate, or from an app's own `env.AI` call, which the app reports and prices with `listCostOfUnits`. A unit line is now written `reported: true`, the host's own exact count; the ledger still reads back an unreported unit line stored before.
The model catalog says what each model is for; `cloudflare:@cf/baai/bge-m3` (1024 dimensions) joins it as the default embedding model, marked in the allow-list and emitted as `DEFAULT_EMBEDDING_MODEL`, priced per input token at a stated bytes-per-token basis. An embedding row names how it is priced (`pricedBy`), and the generator enforces D-102's sunset rules and the request's id shape, and refuses keys a row does not take. `embeddingModel(id, now)` says which model answers a call and at what price, and `servesJurisdiction` whether it serves a scope's jurisdiction (K-84). A chat setting still lists and accepts chat models only.
`ModelCatalogEntry` and `UnitRate` are now unions: a consumer filters catalog entries on `purpose` and narrows a unit rate on `unit`.
The scope-host suite records and folds a `text-byte` line on both adapters.
