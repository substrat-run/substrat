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

## Installing it, and its settings

An ordinary app: `substrat push`, promote it to prod, install it from the team's dashboard. The platform then calls the
app's two standard routes, `/internal/provision` (once, at install) and `/internal/configure` (the Env tab's save), each
answered only to a call carrying the platform's secret. Nothing is kept at provision. The five settings are delivered
to the install and kept per scope in `TrialState`, not read from the script's environment: one script serves every
install, so a setting belongs to the install it was given to. They are plain key-value entries (`cfg:<scope>:<KEY>`) in
`TrialState`: no table. An empty value changes nothing (the Env tab sends a blank secret field so), and the platform sends
entries of its own (`substrat:…`), which the app ignores. Nothing the platform does takes a delivered setting away: the
way to end the trial is a value that does not hold, `IMAP_TRIAL` set to `off` or a new hash, and uninstalling the app
reaches `/internal/delete-scope`, which removes every entry of that scope.

Off unless all five are present and well formed: until then, and again once `IMAP_TRIAL` is anything but `on`, every route answers 404.
The URL is `https`, or `http` to this machine for the tests. Which install a request is for comes from the router's
signed assertion (`readRoutedNode`), never from the request.

No log line carries a client address, a password or a message, and no answer of the two routes carries a value.

| Setting | Holds |
|---|---|
| `IMAP_TRIAL` | the word `on` |
| `IMAP_URL` | the whole URL the bridge is set to call |
| `IMAP_BRIDGE_KEYS` | a JSON list of `{ keyId, jwk }`, the public half of each bridge machine's key |
| `IMAP_ACCOUNT` | the user name a mail client types |
| `IMAP_PASSWORD_SHA256` | the SHA-256 of the app password, in hex |

**There is no password table.** The password is made by its owner, from at least 256 random bits (the hash is unsalted and fast, which is sound only for that), and only its hash is ever set
here. Changing the hash, or setting `IMAP_TRIAL` to `off`, is the revoke: each session reads the install's delivered settings from `TrialState`
before each command and every few seconds while it waits, and asks whether its account (the user name and the start of
the hash) is still the current one; a session that is not is closed with a goodbye. A change reaches an open session at
its next check, with no push and no restart.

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

## Removing it

The app is for one trial. When the trial ends, in this order:

1. **Empty its data first.** Set `IMAP_TRIAL` to `off` in the Env tab (or change `IMAP_PASSWORD_SHA256`): every open session sees that its
   account is no longer current within one check and is closed, and a closed connection gives its place back. What
   `TrialState` still holds is then the delivered settings (they go with the install, see step 2) and rows with an expiry (a session's claim lasts `CLAIM_MS`, two minutes in
   `src/deps.ts`; an attempt count decays), and the object's alarm sweeps them every five minutes while it holds
   anything, then stops. Wait a quarter of an hour before the next step.
2. **Delete the app's script** from the test environment, through the platform's own script delete. That call is
   `DELETE …/scripts/<name>?force=true` (`packages/control-plane-api/src/wfp.ts`, `createWfpScriptDeleter`): `force` is
   what makes Cloudflare delete the script's Durable Object classes **and their storage** with it, and without it
   Cloudflare refuses to delete a script that defines a class. So the objects' storage goes with the script, and nothing of
   the app's is left in the namespace.
   What that storage holds, so a reader knows what step 1 emptied and step 2 removes: in `TrialState`, the `cfg:<scope>:<KEY>` entries (each install's five settings, so the password's hash and never the
   password; `/internal/delete-scope`, which uninstalling the app from a team reaches, removes the install's entries), the `sessions`
   table (the account as user name plus the start of the password hash, and the connection id) and the `attempts` table
   (a count per name tried); in each `ImapSession`, a `used` and an `ended` marker and an alarm, from the bridge's
   `WebSocketHost` (`packages/inbound-connection/src/host-websocket.ts`). No message and no password is stored.
   If the script is removed some other way and the storage stays, the content is the tables and entries above and a few
   markers: delete the script again with `force=true`, which is the one step that removes a class's storage.
3. **Delete the code**, in one change: `apps/imap-trial`; the `@substrat-run/imap-trial` devDependency in
   `apps/tcp-bridge/package.json` and the line of `apps/tcp-bridge/build.mjs` that bundles `../imap-trial/src`, with
   `apps/tcp-bridge/test/imap-trial.test.ts`; the `'imap-trial'` branch of `app` and the `front` option in `apps/tcp-bridge/scripts/config.ts`
   and the `imapTrial` option in `apps/tcp-bridge/test/harness.ts`; this app's `PERMISSIONS.md` (it goes with the
   directory); its entry in the private list of `packages/contracts/test/store-driver-repository.repo.test.ts`; its
   entry in `ALLOWED` in `tools/problem-refusals.mjs`; and its row in the layout table in `CLAUDE.md`. Then
   `pnpm install` refreshes the lockfile.

`packages/imap-server` stays: it knows no app and is connected to nothing deployed.

## Tests

`pnpm --filter @substrat-run/imap-trial test` runs the settings, the mailbox, the attempt store
(held to `checkAttemptStore`) and a real IMAP library against the handler, the object's logic in
memory, and what ending access does to an open session. `apps/tcp-bridge/test/imap-trial.test.ts`
runs the app in workerd behind the real bridge.
