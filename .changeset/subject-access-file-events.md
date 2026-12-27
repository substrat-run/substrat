---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

A person's access package now carries the file events that are theirs and not keyed to them: one on their own record, read whole, and one naming them as uploader, minter or revoker on a record not matched to them, as their act, the file's facts and the record's type, never that record's id, its file name marked for the controller to judge. Both are bounded walks, at most 2000 rows a page by default (`subjectScanRows` on either host), and each page says how far it got. The access request reads at most 150 walk pages by default (`subjectAccess.walkPages`); past it the package is still returned and says, in the package, its HTML page and the receipt (`notSearched`), which walk stopped at which event type and time. It also names the person's record types whose file events were not read because they have no single-column key. The limit of 50 pages counts the items the package carries, not the pages read, and the access log counts file events too. A file event on the person's record that is classified to another person is marked for the controller to judge its file name. A colleague a file event names is masked in the package as their actor is. `subjectFileAccessContractSuite` holds the read on both adapters.
