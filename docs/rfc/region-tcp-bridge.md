---
status: proposed
layer: plan
description: A stateless TCP-to-WebSocket bridge on a region's workerd nodes, so an app hosted on Cloudflare can serve IMAP (and later SMTP submission). The bridge ends TLS, moves bytes over one signed WebSocket per connection and knows no mail protocol; the app's Durable Object speaks IMAP and checks app-specific passwords. Two independent nodes, no cluster.
---

# RFC: a TCP bridge on the region nodes, first for IMAP

**Status:** proposed. **Tracks:** #5228, part of #4642. **Code:** [apps/tcp-bridge](../../apps/tcp-bridge/README.md)
(the bridge, its tests, and a throwaway IMAP backend used only to drive it).

## 1. Problem

A Worker cannot listen on a TCP port. An app hosted on Cloudflare that holds mailboxes can
therefore not offer IMAP (port 993) to an ordinary mail client, whatever it stores. workerd
can: its `tcp` socket accepts connections, optionally ends TLS, and hands each to a worker's
`connect()` handler. The region nodes already run workerd. This RFC puts a small worker there
that carries each accepted connection to the app over one outbound WebSocket, and leaves every
protocol decision to the app.

```
mail client ──TLS:993──▶ workerd on node A or B ──wss, signed──▶ app worker ──▶ session DO ──RPC──▶ mailbox DO
               (connect() handler, the bridge)                   (Cloudflare)    (speaks IMAP)       (holds the mail)
```

## 2. The bridge holds no state, so it needs no cluster

Each connection lives on exactly one node, in one `connect()` invocation, and dies with it.
Nothing is shared between connections except counters for limits (§7). There is no Durable
Object, no storage and nothing to hand over. So the bridge runs as a plain `workerd serve` with
**no `--experimental` cluster, no bucket and no lease**. Two nodes are two independent copies of
the same configuration; when one goes away, its clients reconnect to the other.

The cluster's 20-second takeover (measured in the workerd trial) does not apply: there is no
object to take over. What a client sees when a node goes away is a closed connection, then a
new one to the other address. IMAP clients do this routinely, since NAT boxes and phones drop
idle connections all the time. The trial measures the gap (§12).

What this gives up: limits are per node (§7), so a single address gets at most twice the
per-node allowance across the pair. The limits that matter for abuse, failed sign-ins, are
the app's and hold across both nodes because the app sees every attempt.

## 3. Who ends TLS

**workerd does**, on the bridge's own `tcp` socket with `tlsMode = implicit`. That is proven on
the nodes (TCP with TLS into a worker's `connect()` handler) and keeps the client's bytes
encrypted until they are inside the bridge process and back inside TLS to Cloudflare.

The alternatives, and why not:

| option | why not |
|---|---|
| Caddy | Plain Caddy proxies HTTP. Raw TCP needs its layer 4 module, which means a different Caddy build, and Caddy is not to change for this. |
| TLS passthrough to the app | Workers have no server-side TLS. The app would have to run a TLS stack in WebAssembly per connection, and certificates would live on the Cloudflare side. A later option (§13), not a first step. |
| a separate terminator (HAProxy, stunnel) | One more process per node, and a second hop on the node, for no capability workerd lacks except hot certificate reload. |

### 3.1 Getting the certificate onto both nodes

Each node's Caddy today certifies only its own per-node name, with HTTP-01. That does not
extend to a name both nodes answer: with the name resolving to both, Let's Encrypt's
validation request may reach the node that did not ask, and fail. Neither node's Caddy is
changed for this.

Proposed: **DNS-01, issued independently on each node** by a small ACME client run from a
systemd timer, writing the key and chain to a directory only the bridge's user can read.

- Nothing is shared between the nodes, consistent with §2. Each node holds its own key pair
  for the same name; both are valid. Two nodes renewing every 60 days stay far inside Let's
  Encrypt's duplicate-certificate limit.
- The DNS credential is the only secret this adds. It is narrowed by delegation: the public
  name carries `_acme-challenge.<name> CNAME <name>.<validation zone>`, and the token can edit
  only the validation zone. A customer's own domain later works the same way: the customer
  adds one CNAME, never gives us their DNS.
- The alternative, one issuer copying the certificate to both nodes over the private network,
  holds the DNS token in one place but makes renewal depend on that one place. Either is
  acceptable; the per-node issuer is the simpler failure story.

### 3.2 Renewal without extra dropped connections

workerd reads a certificate once, at start (`embed` in the configuration; the schema has no
reload, and SNI-based keypair selection is a `TODO(someday)` there). A renewed certificate is
therefore picked up by a restart. The design makes that restart the **planned release restart**
(§9), never a separate event:

- The timer renews at two thirds of the lifetime (day 60 of 90). The new files wait.
- Releases restart each node anyway, one node at a time, with the drain of §9.
- If no release has happened by 14 days before expiry, the timer schedules the same drained
  restart on its own node, never both nodes in the same hour.

So renewal costs no connection a release would not already cost. Truly zero-drop renewal needs
hot reload in workerd; worth asking upstream, not worth working around.

## 4. How the bridge proves itself to the app

The app accepts a bridge WebSocket only if the upgrade request carries a valid signature from
a key it knows. Without one, anybody could open the WebSocket and claim to be a mail client at
any address.

- **Ed25519, one key per node**, the primitive the platform already signs with when it calls an
  app ([K-58](../decisions/K-058-a-call-from-the-platform-to-a-vertical-carries-an-ed25519-envelope-and-a-deployed-vertical-holds-public-keys-only.md)). The private
  key is a file only the bridge's user reads; the app holds the public keys (a JSON list of `{ keyId, publicKey }`), so the app's configuration
  leaking forges nothing. One node is revoked by removing its key id.
- **What is signed:** `substrat-tcp-bridge/v1`, key id, a timestamp, a connection id (128
  random bits), the listener name, the target URL, and the client's address and port, joined
  by newlines. These travel as `X-Bridge-*` headers on the upgrade request.
- **Freshness and replay:** the app refuses a timestamp more than 60 seconds away from its
  clock. The connection id names the session Durable Object (§5), so a replayed upgrade lands in
  a session that already has its WebSocket and is refused there; no separate replay table.
- **The client address is a claim the bridge signs**, never a header the client could set: the
  client speaks IMAP, not HTTP, so it has no way to add one.

Web Crypto's Ed25519 exists in workerd and in Workers, so neither side imports a library.
The bridge's outbound TLS checks the app's certificate against the public CAs.

## 5. Name to target: a fixed list, never the client's choice

With implicit TLS, workerd ends the handshake before the worker runs; the worker sees neither
the SNI the client sent nor anything else from the handshake. And one listener has one key pair.
So the mapping is **per listener**:

```json
{ "listeners": { "993": { "name": "imap-demo", "target": "https://<app host>/__tcp/imap" } } }
```

The bridge reads `localAddress` from the accepted socket, takes its port, and looks it up. A
port not in the list closes the connection. The target URL comes only from this configuration,
which the release ships; nothing the client sends can change it. As a second fence the bridge
refuses a configured target that is not `https:` on a host in `allowedTargetHosts`.

One name per listener is enough for the first app. Many names on 993 (customers' own domains)
need either one address per name (IPv6 makes that cheap) or SNI-based selection in workerd.
That is a phase 2 decision, recorded in §13.

**On the app's side**, the worker validates the signature, then routes to a **session Durable
Object keyed by the connection id**, which accepts the WebSocket with the Hibernation API and
speaks IMAP. Sign-in checks an **app-specific password** (one the app issues and the person can
revoke separately, never their account password, and never something the bridge sees in a form
it understands). After LOGIN the session talks to the **mailbox Durable Object** by RPC. IDLE
registers the session with the mailbox; new mail makes the mailbox call the session, which wakes
and writes `* n EXISTS` on its hibernated WebSocket.

## 6. Back-pressure, both ways

Neither a Worker's nor a Durable Object's WebSocket exposes `bufferedAmount`; `send()` queues
without limit. So the bridge and the app run a **credit window**:

- Data travels in binary frames of at most 64 KiB. Control travels in text frames
  (`{"t":"credit","n":…}`, `{"t":"eof"}`, `{"t":"drain"}`, `{"t":"ping"}`).
- **Client → app:** the bridge reads from the TCP socket only while the bytes it has sent and
  the app has not credited stay under the window (256 KiB). The app credits what it has
  processed. A slow app stops the bridge reading, the TCP receive window fills, and the client
  slows down. TCP does the rest.
- **App → client:** the app sends at most a window ahead of the credit the bridge returns. The
  bridge returns credit only once a write to the TCP socket has completed. A client that does
  not read fills its TCP buffer, the bridge's write waits, no credit flows, and the app stops.
- So memory per connection is bounded by the window on each side, whatever either end does.

## 7. Limits

Per node, held in the worker's memory (one isolate serves every connection):

| limit | first value | why |
|---|---|---|
| connections per client address | 20 | a mail client opens one per folder it watches, typically 2 to 10 |
| new connections per client address | 30 a minute | stops a reconnect loop or a scan from costing upgrades |
| connections in total | 1,000 | about 160 KB each, under the unit's 256 MB cap with room (§12) |
| idle, both directions silent | 31 minutes | IDLE is re-issued at least every 29 minutes (RFC 2177); a connection silent past that is dead |
| a write to the client making no progress | 60 seconds | a client that stopped reading |
| WebSocket upgrade | 10 seconds | the app not answering |

Pre-authentication time, failed sign-ins and per-account connection counts are **the app's**,
because only the app knows where authentication happens in the protocol, and only it sees
attempts on both nodes. It receives the client address in the signed headers for that.

**Half-close.** The client's FIN becomes `{"t":"eof"}`; the WebSocket stays open so the app can
finish writing. The app's close becomes a flushed FIN to the client. A reset on either side
closes the other with a reason.

## 8. Idle connections against Cloudflare's limits

- The session Durable Object uses the **Hibernation API**: while a client idles, the object is
  evicted and bills no duration; the WebSocket stays connected to Cloudflare's network.
- The bridge sends `{"t":"ping"}` every 5 minutes; the session sets it as an **auto-response**,
  which Cloudflare answers without waking the object. That keeps every hop between the node and
  Cloudflare from timing the connection out, and lets the bridge notice a dead WebSocket.
- **App deploys** keep hibernated connections open. A **Cloudflare runtime update** disconnects
  WebSockets after a 20-minute grace period; the client reconnects.
- A received message may be up to 32 MiB; frames here are 64 KiB.
- One Durable Object accepts at most 32,768 hibernatable WebSockets. A session object holds one.

## 9. Restart for a release

Measured locally on workerd 1.20261217.1: after SIGTERM, workerd stops accepting but leaves new
connections in the kernel's backlog without a TLS handshake, and exits only when the **last open
connection** closes. An IMAP IDLE can hold it for 29 minutes, and a new client waits in the
backlog meanwhile instead of failing over. So a restart is **drained explicitly**:

1. `ExecStop` calls `POST /drain` on the bridge's admin socket (loopback only).
2. The bridge closes new connections at once, so a client fails over to the other node in
   milliseconds, and sends `{"t":"drain"}` on every open WebSocket.
3. The app writes `* BYE` at the next point the protocol allows and closes. The client
   reconnects, to the other node.
4. SIGTERM follows; whatever is still open after `TimeoutStopSec` is killed.

One node at a time, waiting for the restarted node to accept TLS before the next.

## 10. What is logged

One line when a connection opens and one when it closes: connection id, listener, client
address and port, node, bytes each way, duration, how it closed (client, app, idle, limit,
drain, error), and refusals with their reason. **Never payload, never credentials**: the bridge
cannot tell a password from any other byte, so it logs no byte at all. The app logs sign-in
outcomes, without the password.

## 11. SMTP submission, later

Submission adds the same shape on 465 (implicit TLS, identical to IMAP) and 587, where the
client starts in plaintext and upgrades with `STARTTLS`. workerd supports that with
`tlsMode = startTls`: the handler calls `startTls()` itself. To keep the bridge protocol-free,
the app would say when: a `{"t":"starttls"}` control frame, after which the bridge upgrades and
the app continues inside TLS. Then the app needs outbound delivery (#4648), SPF and DKIM for
the sending domain, and per-account sending limits. Inbound MX on port 25 is a different
service and a different question (#5228's item on an existing mail server). None of it is
built here.

## 12. Measured

Phase 1, 2026-12-25: the bridge as its own systemd unit on two of the region's trial nodes (one
data centre, 2 vCPU and 4 GB each), beside the workerd cluster trial and untouched by it, bound to
the private network only. workerd 1.20261217.1, the same binary the cluster trial runs. The far
end was the throwaway backend of `apps/tcp-bridge/trial-backend` on a TEST worker. Clients ran on
the nodes (over the private network) unless the row says *tunnel*: from Spain, through SSH.
The certificate was self-signed for a name nobody resolves.

| check | result |
|---|---|
| A real IMAP library through each node: sign-in, LIST, SELECT, APPEND, FETCH, LOGOUT | passes on both |
| NOOP round trip through the bridge to the session object and back | p50 22–24 ms, p95 23–25 ms (n=200, three runs) |
| The same worker over HTTPS keep-alive, no bridge, no Durable Object | p50 23.5 ms, p95 46 ms |
| Accept to IMAP greeting (TLS on the node, then the signed upgrade to Cloudflare) | 380–430 ms; TLS on the node is 3–4 ms of it |
| 15.4 MiB message, APPEND then FETCH, *tunnel* | up 2.3–2.4 s, down 1.4–1.5 s, intact on both nodes |
| 19.5 MiB message, the same | up 2.7–2.8 s, down 1.8 s, intact |
| Memory, bridge idle | 11–13 MB (cgroup) |
| 500 idle connections (signed in, in IDLE), held 120 s | +83 MB, 0 failed; 4 file descriptors each |
| 1,000 idle connections, two client addresses, held 150 s | +160 MB (about 160 KB each), 0 failed, 4,013 descriptors |
| CPU with those 1,000 idle, measured over 100 s | 1.3 % of one core (3.1 % before the check timer went from 250 ms to 1 s) |
| Bridge killed hard (SIGKILL) under a client sending NOOP every 100 ms | 1 failed command; next NOOP answered on the other node 455 ms later |
| Planned restart (drained, §9) with 21 open connections | every one closed with the app's `* BYE`; restart 0.32 s; the NOOP client back on the other node after 517 ms, 1 failed command |
| 10 clients in IDLE for 28 minutes, through hibernation and 5-minute pings, then new mail | all 10 kept their connections and each saw `* EXISTS` for the new message; all closed cleanly at LOGOUT |
| The cluster trial, celld and Caddy on all three nodes during the trial | unchanged: no restarts, about 2.6–2.9 GB free throughout |

What the numbers say:

- **The bridge adds nothing measurable to a round trip.** A command through the bridge and the
  session object costs what a plain HTTPS request from the node to the same worker costs. The
  latency is the distance from the node to Cloudflare, paid once each way.
- **Opening a connection costs about 0.4 s**, almost all of it the outbound TLS handshake and
  upgrade to Cloudflare. IMAP clients open connections rarely, so this is the one place a
  pre-opened pool of WebSockets could help; not worth it now.
- **Memory is about 160 KB per idle connection** and four descriptors (the client's socket, the
  outbound connection, and what workerd keeps beside them). With the unit's 256 MB cap, a node holds
  about 1,000 at once with room. The default descriptor limit of 1,024 would have stopped a node
  near 250 connections, which is why the unit sets `LimitNOFILE`. Phase 2 should raise the cap to
  512 MB and set the total limit (§7) at 2,000 per node.
- **Failover is the client reconnecting, in about half a second**, both when a node dies and when
  it restarts. The stateless shape holds: no cluster, no bucket, no takeover. One caveat the trial
  could not show: a node that vanishes *without* closing its sockets (power loss, a cut network)
  sends the client no FIN, so a client in IDLE notices only through its own timeouts. That is how
  every IMAP server behaves, and why clients re-issue IDLE.

### Cost of 1,000 idle connections

On the nodes: about 160 MB of memory and 1.3 % of one core on whichever node holds them. No new
server.

On Cloudflare, with the session objects hibernating (estimated from the published prices, not
billed in the trial):

| what | per connection, per month | 1,000 connections |
|---|---|---|
| bridge pings, every 5 minutes, answered by auto-response | 8,760 incoming messages | 438,000 requests (20:1), if auto-answered messages count at all: the docs promise no duration and say nothing of requests |
| client re-issuing IDLE, at most every 29 minutes (DONE + IDLE) | about 3,000 incoming messages | 150,000 requests |
| the session registering with the mailbox on each IDLE, by RPC | about 3,000 calls | 3,000,000 requests |
| duration | only while a message is handled; none while hibernated | well inside the included 400,000 GB-s |

So about 3.6 million requests a month, against 1 million included and $0.15 a million after:
**about $0.40 a month above the Workers Paid plan.** The largest term is the trial backend's
habit of re-registering with the mailbox on every IDLE; a real app that keeps the registration
across renewals brings it under the included amount. Outgoing messages are free.

### What the trial changed in the design

- A connection uses **four descriptors**, not two (`LimitNOFILE` in the unit).
- **`/drain` only sets a flag.** A WebSocket may not be used from another request's context, so
  each connection's own timer sends the drain frame; a first version sent it from the admin
  request and did nothing, silently.
- **The upgrade timeout is a cleared timer**, never `AbortSignal.timeout()`: that signal stays tied
  to the response and closed every healthy connection exactly when it fired (10 s). The tests now
  hold a connection past a short upgrade limit.
- workerd delivers binary WebSocket frames as `Blob` unless `binaryType = 'arraybuffer'` is set.
- **Each connection checks its limits once a second**, not every 250 ms: with 1,000 idle
  connections that timer was the bridge's whole idle CPU, 3.1 % of a core before, 1.3 % after.
- systemd unescapes quotes in `ExecStop` before the shell sees them; the drained stop waited its
  full ten seconds until its pattern lost its quotes.

## 13. Open for phase 2

- A public port 993 in the provider's firewall, a DNS name resolving to both nodes, and a
  public certificate (§3.1), each the owner's decision.
- Many names on one port: one address per name, or SNI selection in workerd.
- TLS passthrough to the app (certificates and keys on the Cloudflare side only), if the
  WebAssembly TLS cost per connection turns out acceptable.
- The real app's session and mailbox objects, and its app-specific passwords.
