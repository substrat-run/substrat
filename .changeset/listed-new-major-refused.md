---
'@substrat-run/kernel': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane': patch
---

A promote of a listed app to a new major is refused until each major is served by a script of its own (K-65, #3539): without one, a new major replaces what every install runs. It is refused whatever it changes, over a version that recorded its artifacts or not, with the reason `new_major_unserved` (kernel: `NEW_MAJOR_UNSERVED_REASON`), beside the `breaking_within_major` refusal. No acknowledgement passes it, and a private app's promote is not judged. The change that builds the serving script per major lifts it.
