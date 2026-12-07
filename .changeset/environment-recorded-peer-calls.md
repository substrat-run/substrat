---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
'@substrat-run/router': patch
'@substrat-run/control-plane': patch
---

A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.
