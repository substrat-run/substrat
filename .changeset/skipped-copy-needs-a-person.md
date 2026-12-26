---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
---

A promote that would take no safety copy of an install, because the install's script serves a copy carried away, is refused with nothing changed until a person names those installs (K-79, amended). The refusal (`pre_promote_copy_skipped`) lists every such install and why; `acknowledge.copySkipped` (`substrat promote --copy-skipped <id,…>`) names them, needs a current review, is taken only from a person's sign-in, and is recorded with the promote's acknowledgements. An install it does not name refuses again, and `withoutCopy` does not stand in for it.
