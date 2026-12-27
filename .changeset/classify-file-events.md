---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/contracts": minor
---

The platform's file events (an attachment added or removed, an upload or download link minted, redeemed or revoked) are classified as they are written: to the record's first named person; else a removal follows its upload's event (its person, or the person who uploaded) and names nobody when that event cannot be found, and any other file event goes to the person it names (the uploader, or the link's minter or revoker) when that person acted; else to nobody. A process run's end (`job.run-ended`) is classified to the run's subject or the person who started it. A classified event is emptied when its person is erased, and the lake seals it. A host that ships to a lake needs its wrapping key, or sealing turned off on purpose: without either, its lake waits and nothing is lost meanwhile, and the drain's error now says so. A consumer handed an event erased before its delivery gets no payload, and a strict parse dead-letters that delivery alone. `fileEventSubjectContractSuite` holds the rule on both adapters. Every erasure receipt now says that a copy of an event shipped to the lake in the clear is not reached by the erasure, and the count of kept file events leaves out one classified to the person, which the erasure empties.
