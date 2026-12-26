# IMAP trial

A throwaway app that proves one path: a mail client, over IMAP, through the TCP bridge
(`apps/tcp-bridge`), to an app on the platform. It serves five made-up messages from one
read-only mailbox. It holds no real mail and is meant to be pushed to TEST by hand and deleted
after the trial. It has no deploy workflow, and nothing in the repository names a host, an
address or a key.

## What it answers

One GET at one exact URL (the `IMAP_URL` setting's path). Anything else, or the switch off: 404.
No WebSocket upgrade: 426. A signature the bridge's keys do not verify: 403. Otherwise the upgrade
goes to a Durable Object per connection (`ImapSession`), which runs `@substrat-run/imap-server`
under the bridge's `WebSocketHost`. One more object (`TrialState`) counts wrong passwords and the
sessions open: five at most.

## Settings

Off unless all five are present and well formed. The URL is `https`, or `http` to this machine for the tests.

No log line carries a client address, a password or a message.

| Setting | Holds |
|---|---|
| `IMAP_TRIAL` | the word `on` |
| `IMAP_URL` | the whole URL the bridge is set to call |
| `IMAP_BRIDGE_KEYS` | a JSON list of `{ keyId, jwk }`, the public half of each bridge machine's key |
| `IMAP_ACCOUNT` | the user name a mail client types |
| `IMAP_PASSWORD_SHA256` | the SHA-256 of the app password, in hex |

**There is no password table.** The password is made by its owner, from at least 256 random bits (the hash is unsalted and fast, which is sound only for that), and only its hash is ever set
here. Changing or clearing the hash is the revoke: each session asks, before each command and every
few seconds while it waits, whether its account (the user name and the start of the hash) is still
the current one, and a session that is not is closed with a goodbye.

## Limits worth knowing

- **Five places in all**, for every device together. A mail program that opens several connections at once may find the
  sixth refused with a reason.
- **What the check costs.** Each open session is woken every 4 seconds to ask whether its account is still the current
  one, and asks the one small object each time: about 900 wakes and 900 calls an hour per session. A revoke ends a session
  within that and one check, also in the middle of a long read or a burst of commands.
- **A revoke and a slow reader.** One message is written in slices of 64 KiB, and the account is asked about again between
  slices, so a reader that takes a little at a time is cut off about one slice plus the check interval after a revoke, with
  no goodbye inside the message (the client would read it as message bytes). A reader that stops entirely holds the write it
  is in until the bridge's 60 second stall limit closes the connection; if it resumes first, the next slice finds the revoke.
- **IDLE announces nothing.** The mailbox is fixed, so nothing is lost; a client sees a change only when it asks.

## Tests

`pnpm --filter @substrat-run/imap-trial test` runs the settings, the mailbox, the attempt store
(held to `checkAttemptStore`) and a real IMAP library against the handler, the object's logic in
memory, and what ending access does to an open session. `apps/tcp-bridge/test/imap-trial.test.ts`
runs the app in workerd behind the real bridge.
