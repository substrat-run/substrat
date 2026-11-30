---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane': patch
'@substrat-run/router': patch
---

A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
