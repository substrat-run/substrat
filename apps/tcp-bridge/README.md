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
| `scripts/config.ts` | Writes a node's `config.capnp` beside the files it embeds. The tests use the same function |
| `deploy/tcp-bridge.service` | The systemd unit: own user, memory cap, drained stop |
| `trial-backend/` | **Throwaway.** Just enough IMAP over the bridge's WebSocket to drive it with a real IMAP library. Deployed only with `--env test`, for a trial, and deleted afterwards |
| `test/` | Two real workerd processes and real sockets: a real IMAP client through TLS and the bridge, and the bridge's own refusals, limits, half-close, stall and drain |

```sh
pnpm --filter @substrat-run/tcp-bridge test        # builds dist/, then runs vitest
```

The tests need `openssl` on the path, for a throwaway certificate.

## A node

```sh
pnpm --filter @substrat-run/tcp-bridge build
tsx scripts/config.ts bridge <dir> <options.json>   # options: see BridgeFiles in scripts/config.ts
```

Copy `<dir>` to `/etc/tcp-bridge` (owned `root:tcp-bridge`, mode 640), the workerd binary to
`/opt/tcp-bridge/workerd`, and the unit with `@ADMIN_PORT@` filled in. The node's signing key is
`signing.jwk` in that directory; the app holds only its public half.
