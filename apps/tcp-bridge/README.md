# tcp-bridge

A stateless TCP-to-WebSocket bridge for a region's workerd nodes, so an app hosted on Cloudflare
can serve IMAP (#5228, part of #4642). The design, and what was measured on two nodes, is
[docs/rfc/region-tcp-bridge.md](../../docs/rfc/region-tcp-bridge.md).

```
mail client ──TLS──▶ workerd connect() (this worker) ──signed wss──▶ app worker ──▶ session DO ──▶ mailbox DO
```

The bridge ends TLS, carries each connection over one WebSocket under a credit window, signs who
the client is, and knows no mail protocol. It holds no state, so it runs as a plain
`workerd serve` on each node: no cluster, no bucket, no lease.

| path | what |
|---|---|
| `src/bridge.ts` | The worker: `connect()` for the TLS listeners, `fetch()` for the loopback admin socket (`GET /health`, `POST /drain`) |
| `src/wire.ts` | What the bridge and the app share: the Ed25519-signed upgrade and the frames |
| `src/config.ts` | The `CONFIG` binding's shape: listeners by port, allowed target hosts, limits |
| `src/inbound.ts` | The inbound-connection contract protocol code is written against, whichever way the connection came (RFC §14) |
| `src/host-websocket.ts` | The contract in a Durable Object, over this bridge's WebSocket; the object may hibernate between events |
| `src/host-socket.ts` | The contract in a Worker's `connect()`, as Cloudflare Spectrum or workerd calls it |
| `scripts/config.ts` | Writes a node's `config.capnp` beside the files it embeds. The tests use the same function |
| `deploy/tcp-bridge.service` | The systemd unit: own user, memory cap, hardening, drained stop |
| `deploy/tcp-bridge-firewall.{service,timer}` | Restarts the bridge, drained, if its firewall table was removed; the table itself (`tcp-bridge.nft`, the limits before the TLS handshake, RFC §7) is written per node by `scripts/config.ts` |
| `src/admission.ts` | Who may open a connection: per source (IPv4 address or IPv6 /64), in total, with bounded tables |
| `trial-backend/` | **Throwaway.** Just enough IMAP (`src/imap.ts`, written against the contract) served both ways: behind the bridge and in `connect()`. It runs only under workerd, in the tests: the package has no way to deploy it |
| `load/` | **Opt-in, never part of the test gate.** A load trial (#5274): many TLS clients through real workerd processes to the trial backend, measuring memory, descriptors and CPU per connection count, a node taking over the other's, the rate of new connections, and the per-source limits. `pnpm --filter @substrat-run/tcp-bridge load idle`; header of `load/run.ts` lists the rest. It guards the machine it runs on: stops below 25 % free memory, opens at most 2,000 connections between waits for TIME_WAIT to fall under 1,000, and never more than 4,000 at once |
| `test/` | Two real workerd processes and real sockets: the contract suite and a real IMAP client over both hosts, and the bridge's own refusals, limits, half-close, stall and drain |

```sh
pnpm --filter @substrat-run/tcp-bridge test        # builds dist/, then runs vitest
```

The tests need `openssl` on the path, for a throwaway certificate.

## A node

```sh
pnpm --filter @substrat-run/tcp-bridge build
tsx scripts/config.ts keygen signing.jwk <keyId>      # the node's key, 0600; prints the app's public-key entry
tsx scripts/config.ts bridge <dir> <options.json>
```

`options.json` is `BridgeFiles` from `scripts/config.ts` with one difference: instead of the key
itself (`signingJwk`), it names the file holding it, `signingJwkPath`, which the CLI reads.

Copy `<dir>` to `/etc/tcp-bridge`, owned `root:tcp-bridge`, the directory mode 750 and its files
640 (the bridge's user must be able to enter the directory to read them), the workerd binary to
`/opt/tcp-bridge/workerd`, and the three units to `/etc/systemd/system`: `tcp-bridge.service`
with `@ADMIN_PORT@` filled in, `tcp-bridge-firewall.service` and `tcp-bridge-firewall.timer`. The
bridge requires the timer, so it does not start without it. Root loads `tcp-bridge.nft` before each
start, and the unit refuses unless the file and `/etc/tcp-bridge` are owned by root and writable by
root alone: whoever can write that file controls the node's whole firewall. The node's signing key is
`signing.jwk` in that directory; the app holds only its public half.

## Memory rounds on a node

The load tool (`load/run.ts`) starts its own bridge, so a run on a node measures that node's memory
and CPU, not a laptop's. Run it on a node of the planned size (Linux, cgroup v2, kernel 5.19 or later
for `memory.peak`) with nothing else on it, never against a running bridge, and with the bridge in a
**scope that carries the unit's own `MemoryMax`**, so the limit that is judged is the limit that holds:

```sh
pnpm --filter @substrat-run/tcp-bridge build
cd apps/tcp-bridge
ulimit -n 20000                                   # this shell only; the run opens about a thousand sockets
LOAD_BRIDGE_WRAP="systemd-run --scope --quiet -p MemoryMax=768M --" \
  pnpm exec tsx load/run.ts readers --n 1000 --budget 32 --msg 1024 --hold 30 --rounds 8 > rounds.jsonl
```

(`systemd-run --scope` needs root, or `--user` with memory delegated to the user.) Put the unit's
`MemoryMax` in place of `768M` if it differs. The tool reads the **scope's** `memory.peak`,
`memory.current`, `memory.max` and `memory.stat` (`anon`, `sock`, `kernel`) after each wave and after
each close, and prints a last line, `{"verdict":"pass"|"fail","problems":[…]}`, with a nonzero exit on
a fail. It fails, rather than passes, when it cannot read the scope, when the scope has no
`MemoryMax`, or when fewer than eight rounds ran.

`readers` opens signed-in clients that never read, so the node holds buffered output for each of
them until the budget closes the slowest. Each round prints a line after the wave (the readers open)
and one after everything is closed and 20 seconds have passed, each with the bridge's resident size,
the kernel's socket memory, the process's memory regions and the scope's figures.

**Pass** (`load/rounds.ts`, held by `test/rounds.test.ts`, which also shows it failing):

- `memory.peak` stays at or under **85 % of `MemoryMax`**: room for what the node also needs;
- the settled anonymous memory (`anon`, after the close) does **not rise by more than 2 % of
  `MemoryMax`** (15 MB at 768 M) from round 4 to round 8. The allocator keeps memory after a close, so a
  level is expected and a high level is the peak rule's to judge; only a rise is a leak. The size is
  because about 5 MB between rounds was seen with 100 readers, so 15 MB over four rounds is noise, while
  a leak of 16 KB a reader is 16 MB a round at 1,000.

Do not run this with a thousand readers on a shared development machine.
