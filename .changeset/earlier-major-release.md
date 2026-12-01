---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane': patch
---

An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
