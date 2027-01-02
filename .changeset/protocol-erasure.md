---
'@substrat-run/engine-protocol': minor
---

A subject erasure blanks a party's sealed address and the reason they gave, the note on an answer with the one who wrote it, and the reason a protocol was voided with the one who voided it. Every note and reason goes on a protocol about the person. The answers, the signatures and their labels stay, and a signature still verifies. A party named without a `ref` is found only once they have signed. `protocolEntities` gains the template, response, signature and signature-request tables. An app stops building if its own event about a protocol carries `voided_reason`, or about one of the four a column that is now erased: take the field off the event. No migration.
