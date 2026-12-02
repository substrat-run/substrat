---
"@substrat-run/contracts": minor
"@substrat-run/connector-fortnox": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A first-party connector's `sweep` call may carry the deployment's configuration (`config`), as its probes and its dispatch already may (#3377). Fortnox's poll of one scope on request is now one such call: `runFortnoxCall` serves `sweep` in process, reading its provider hosts and consent set from the call's `config` (`fortnoxCallConfig` builds it), and `sweepFirstPartyScope` opens the connection where the scope's binding says and makes the call. What a poll answers is unchanged.
