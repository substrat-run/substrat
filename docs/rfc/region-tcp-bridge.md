---
status: proposed
layer: plan
description: A stateless TCP-to-WebSocket bridge on a region's workerd nodes, so an app hosted on Cloudflare can serve IMAP (and later SMTP submission). The bridge ends TLS, moves bytes over one signed WebSocket per connection and knows no mail protocol; the app's Durable Object speaks IMAP and checks app-specific passwords. Two independent nodes, no cluster. Protocol code is written against one inbound-connection contract, so a name can move to Cloudflare Spectrum by DNS and configuration alone.
---

# RFC: a TCP bridge on the region nodes, first for IMAP

**Status:** proposed. **Tracks:** #5228, part of #4642. **Code:** [apps/tcp-bridge](../../apps/tcp-bridge/README.md)
(the bridge, the inbound-connection contract and its two hosts, their tests, and a throwaway
IMAP backend used only to drive them). §14 is how the same protocol code also runs behind
Cloudflare Spectrum.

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
  key is a file only the bridge's user reads; the app holds the public keys (a JSON list of `{ keyId, jwk }`, each `jwk` an Ed25519 public key), so the app's configuration
  leaking forges nothing. One node is revoked by removing its key id. The key is made for the
  bridge alone, on its node (`scripts/config.ts keygen`, written 0600 for its owner): it is
  never the platform's K-58 signing key, and the signed context string `substrat-tcp-bridge/v1`
  keeps its signatures from being read as any other envelope.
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
  (`{"t":"credit","n":…}`, `{"t":"eof"}`, `{"t":"drain"}`, `{"t":"ping"}`, and, from the app only,
  `{"t":"auth"}`: §7). A frame a side does not know is ignored and counted (`unknownFrames` in
  `/health`), never a reason to close, so a later addition has no deploy order.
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
| connections per source | 200 | an office behind one address: 10 people, each client holding one connection per watched folder (3 to 6), is 30 to 60, and all of them reconnect at once when a node drains for a release (§9) |
| new connections per source | 120 a minute, refilled evenly, with a burst of 200 (as many as it may hold) | stops a reconnect loop or a scan from costing upgrades, without dropping that office's reconnect |
| sources remembered | 50,000 | bounds the bridge's tables; a new source is refused while they are full, and one whose rate has refilled is forgotten |
| sources the firewall remembers | 500,000 per address family | a blind ACK holds an entry for about 2 s, so keeping the sets full takes some 250,000 distinct forged ACKs a second (about 100 Mbit/s); about 180 bytes an entry by the kernel's structures, not yet measured, so up to about 90 MB per family, taken only while entries are held |
| connections per /48 (IPv6) | 800, over all its /64s | a site is given a /48: 65,536 /64s, each allowed 200 connections by the row above, so the /64 key alone binds a holder of one not at all. Four times a /64: an office and its neighbours behind one provider prefix |
| new connections per /48 (IPv6) | 480 a minute, burst 800 | the same, for the rate: a scan across the /64s of one /48 spends this bucket, not 65,536 |
| connections not yet signed in | 25 % of the total (`preAuthShare`, above 0 to 1) | so a stranger who opens and holds connections can never fill the node for the people who are signed in: at the total of 1,000 at most 250 are not signed in, and the other 750 places are for signed-in connections. Enforced from the first connection on every listener whose `signInSignal` is `required` (the default); when full, a newcomer makes room (below) |
| buffered bytes, node-wide | 32 MB (`bufferBudget`), both directions | each connection may hold a window of 256 KiB each way (§6), so a thousand clients that stop reading could hold 256 MB between them and take the unit over its memory cap, and with it every connection. Over the budget the slowest connection is closed first (below) |
| connections in total | 3,000 | about 160 KB each, under the unit's 768 MB cap with room; one node can take every connection of the other while the two hold at most 3,000 together (§12, load trial) |
| idle, both directions silent | 31 minutes | IDLE is re-issued at least every 29 minutes (RFC 2177); a connection silent past that is dead |
| a write to the client making no progress | 60 seconds | a client that stopped reading |
| WebSocket upgrade | 10 seconds | the app not answering |
| the app's close of its WebSocket | 3 seconds (`appCloseMs`) | the app answers the bridge's close with its own; one that does not has its connection ended from the bridge |
| a connection's place while its socket closes | 3 seconds (`closeMs`) | the place is counted until the socket is closed, or until this runs out; then it is freed |
| what a client still sends after a clean end | read and discarded after the last byte is flushed and before the bridge's own end, until the client is quiet for an eighth of 2 seconds, 2 seconds have passed or 1 MiB has come (`lingerMs`, `lingerBytes`); it is outside the flush limit, so a node's worst case for a connection already ending is `drainMs` + 2 × `stallMs` + `lingerMs` + `closeMs` (the flush, and the close, each within `stallMs`) | a socket closed with received data unread is reset, and the client loses what it had been sent and not yet read; connections linger in parallel |

A **source** is an IPv4 address, or an IPv6 /64 (an IPv4-mapped address counts as its IPv4
form): whoever holds a /64 holds 2^64 addresses, so a limit keyed on the whole address binds
nobody. An IPv6 source also counts in its **/48**, for the connections held and for the rate, each
a bucket of its own beside the /64's; both must have room, and the refusals are `per-prefix` and
`rate`. (The node's firewall below still counts by /64 only: the /48 aggregate is the bridge's,
after TLS. Its set of /64s is bounded as the other, by `sources`.) Every count is taken at admission, before the upgrade, so connections still upgrading
count against the total.

**Before the TLS handshake** none of this applies: workerd ends TLS before the bridge runs, and
it keeps a connection that never starts or never finishes its handshake open. Measured: a silent
connection and one that sent half a ClientHello were both still open after 300 seconds, and the
bridge never saw either. So the node's firewall holds the limits before workerd does, in rules
`writeBridge` writes beside `config.capnp` from the same listener ports and limits
([`scripts/config.ts`](../../apps/tcp-bridge/scripts/config.ts), `renderFirewall`). Every limit
counts a connection once its TCP handshake has completed. The client's SYN and the node's SYN-ACK
on the listener ports are left untracked, for connections to this node only (`fib daddr type local`):
a connection the node forwards to the same port, such as a container's behind NAT, stays tracked,
since NAT runs on its entry. So connection tracking first meets a connection at the
client's ACK, the packet a forged source address can never send, and takes it up as new there (the
kernel's default, `nf_conntrack_tcp_loose`; no setting is changed). A SYN counts against nothing,
so spoofed SYNs cannot fill the total or the sets, and the kernel's SYN cookies absorb a SYN flood
as they would without the rules. A blind ACK is taken up as well, but the node answers it with a
reset, which closes its entry, so it counts for that round trip rather than for the minute a
half-open SYN would. A connection is judged once, when it is taken up, however many packets it
carries. A refusal is a TCP reset just after the handshake, so workerd never accepts the
connection. (The alternative, synproxy in front of the ports, wants `nf_conntrack_tcp_loose` off,
and that setting holds for the whole network namespace and so for every other service on a shared
node.)

- per source, connections at once, by IPv4 address and by IPv6 /64. The rate of new connections is
  left to the bridge, after TLS: before the handshake a blind ACK from a spoofed address would spend
  that address's rate, and so let anyone shut out an office whose address they know;
- across all sources, the bridge's total plus a tenth, for connections still in their TLS
  handshake, which the bridge has not seen yet. This is the fence against many sources, a botnet or
  one IPv6 /48 holding 65,536 /64s;
- a new source the per-source sets cannot take, because they remember 500,000 already, is refused,
  as the bridge refuses it `busy`. A rule whose set cannot take an element does not apply, so
  without a check after each insert the per-source limit would fail open.

The rules are their own nftables table. The unit loads them before every start, when nothing is
open, and fails to start without them, or if the file or its directory is writable by anyone but
root (root loads whatever it says). Replacing the table beside open connections would start its
connection counts at zero, so it is never reloaded in place: the bridge restarts with nftables, and
when nftables reloads (a stock `nftables.conf` begins with `flush ruleset`) or
`tcp-bridge-firewall.timer` finds the table gone within 30 seconds, the bridge is restarted,
drained, and loads it again. A test loads the rules into a Linux network namespace and probes each
limit with real connections from a second namespace, a veth hop away as a remote client is: a
source whose handshakes never complete uses up none of them, a blind ACK leaves no count behind, a
completed connection counts once, a source is forgotten once its connections close, and a
connection from a third namespace masqueraded through the node to the same port still connects. The node's own kernel is checked before the port opens (§13).

**Pre-authentication time** is the app's, because only the app knows where authentication
happens in the protocol. The inbound contract gives it a deadline the host keeps across a sleep
(§14.1), and the trial IMAP handler uses it: a connection not signed in after 15 seconds is
closed, and so is a literal (or a chain of them) that moves less than 64 KiB in 60 seconds, so
a client trickling a byte at a time cannot keep a held object awake and billed. Before sign-in, a literal may be
at most 1 KiB (a user name or a password). Failed sign-ins and per-account connection counts are
the app's too, since only it sees attempts on both nodes: `MAX_FAILURES` in the trial is per
connection, which is enough for one high-entropy test password, and the real app limits per
account.

**Connections not yet signed in.** Only the app knows when a connection has signed in, so it says
so: one text frame, `{"t":"auth"}`, app to bridge, once, with nothing in it. The bridge **offers**
it: every upgrade carries `x-bridge-features: auth` (not signed: it only tells the app what it may
send), and the app sends the frame only when offered, right after a sign-in succeeds and before the
OK is written. The inbound contract carries it as an optional `signedIn()` the handler calls; the
Durable Object host sends the frame when offered (a repeat after a wake is ignored), the Worker host
has no bridge to tell. Because it is offered and an unknown frame is ignored, **there is no deploy
order**.

Each listener says `signInSignal`: **`required`** (the default) counts every connection of the
listener in the share from the first one, so a restart under attack cannot fill the node before
anyone has signed in; **`none`** is for an app with no such signal, behaves as before and logs once.
With `required` and an app that never sends the frame, every connection stays in the share, and the
first time the share fills with no signal ever seen the bridge logs, once, a `sign-in-signal` line
saying so, with the way out. No listener is in production, so the strict default harms nobody.

**When the share, or the node's total, is full, a newcomer makes room**, so strangers cannot hold
the door shut for someone about to sign in. Only a connection not yet signed in is ever closed for
a newcomer; a signed-in one never is, so a total full of signed-in connections refuses as before.
It is **the oldest connection of the source holding most right now** that is closed, chosen top
down: an IPv6 /32 (the allocation a site or a hosting customer is given), then the /48 in it, then
the /64; an IPv4 /24, then the address in it. Among sources holding the same, the oldest goes. A newcomer
from the source holding most, or from one that holds as much as it, is **refused** (`pre-auth`, or `total`): closing its own oldest would only end the connection about to sign in. The rule keeps no memory: what a source holds
now is all that counts, so there is no table to grow, a person who retries is a newcomer holding one,
a source that closes its connections and opens them again gains nothing by it, and neither does one
that moves to a new network each time while it holds more than a person does. A calm node (the
share not full) closes no one.

What a person gets is **an equal part**: the share ends up divided about equally between the sources
that are trying. A person with one connection is not closed by any source holding more. A person
opening several connections at once gets all of them while few sources are trying and an equal part when many
are; a client that reconnects the refused ones a moment later gets the rest in as places free, because
its own retries never close what it holds (a rule that closed the oldest regardless would close the
client's own, and, against sources that rotate networks, all of them). An office reconnecting
**during** an attack gets its equal part too, so it is slow, slower still with a slow sign-in, and on a calm node it
is all of them; against sources that rotate networks the oldest-first rule lets none of the office in,
which is why the rule is this one. `load/share-sim.ts` runs these cases against the real class.

**What it protects, and where it stops.** A rule with no memory cannot tell a person from a stranger who
holds one connection in each of many networks. The protection holds while the number of separate sources
that reconnect within one sign-in time stays under the number of **places free**, which is the smaller of
what the share has left and what the node's total has left (`/health` shows it as `freePlaces`). So it
**weakens as a node fills up**: with signed-in connections taking most of the total, few places are
free and few sources are enough. A node is to be taken as full well before its total, and capacity is added
before that; no floor of places is reserved for connections not yet signed in. Past that point the
answer is protection in front of the node, or more nodes, not a tighter rule here.

**The price of the /32 level.** Everybody behind one large IPv6 allocation (a mobile carrier, a hosting
provider) counts as **one source** while the node is full: they share an equal part between them, and
a stranger in the same allocation takes from the same part. That is what keeps one allocation, which
holds as many /48s as it likes, from counting as many sources; the cost is carried by the people
inside it. Nothing above the /24 is used for IPv4, since it would charge cloud and carrier ranges with
their neighbours.

The bridge reads the **TCP peer address only** (`remoteAddress` of the accepted socket) and trusts no header, so a proxy or load balancer in front of the node would make every client one source: none may stand in front of the bridge until that is solved. A person behind the **same address** as a stranger shares that address's rate and count (§7), which
the stranger can spend; that is the per-address limit, not this rule. A person on the same /24 but
another address is closed after the stranger's address is, **when the stranger uses one address**: a
stranger who spreads its connections over several addresses of the /24 makes the /24 the source, and
the person's address holds less than theirs only while they hold more.

Counters in `/health`: `preAuthMadeRoom`, `preAuthRefused` (the newcomer's own source holds as much as the
one that would pay, or there is no connection in the share to close) and `freePlaces`. The bridge
logs one `pre-auth-room` line at most once a minute while it is making room, with the same figures, so an
attack is seen. The rate is checked before room is made: a refused attempt costs nothing and closes no one.
The victim is closed from its own timer, within a second, and counts as gone at once, so the node
can briefly hold a few more than its total (the firewall's tenth above it is the fence). Not built,
and the next lever for people who come back: prefer sources that have signed in before (remembered
on the node, bounded, expiring, admitted only on a real sign-in).

**The share and `perAddress`.** One source may hold `perAddress` (200) connections, and the share is
a quarter of the total (250 at 1,000): so a single address at its limit can hold four fifths of the
share, which is an office reconnecting after a restart and is meant. Against several such sources at once
the rule above divides the share equally, so an office is not turned away but gets its part. Neither number is changed here;
if offices grow, the share rises with the total or `perAddress` falls, together.

**Listeners without the signal.** A connection on a `none` listener is in no share. It neither closes a
connection in the share for itself nor is closed for another: when the total is full, a newcomer on
a `none` listener is refused, and one on a `required` listener closes the oldest of the share (never a
`none` connection, never a signed-in one), or is refused if the share is empty.

**An app that never signals, under `required`, keeps every one of its sessions in the share**,
signed in or not, since the bridge cannot tell: they are then the ones closed first for a newcomer
once the share is full. So **an app must call `signedIn()` before its listener opens**, and a
listener whose app cannot is set to `none`.

**The configuration fails closed.** `signInSignal` is exactly `"required"` or `"none"`;
`preAuthShare` is a number above 0 and at most 1; `perPrefix`,
`newPerPrefixPerMinute` and `bufferBudget` are whole numbers of at least 1. Anything else stops
`writeBridge` with a line naming the value, and a bridge that is nevertheless handed one refuses every connection and
says why once: a mistyped limit is never no limit (`configProblems`, tested for each).

**Buffered bytes.** Each side of a connection may hold a window of 256 KiB (§6): bytes the app has
sent that the client has not read, and bytes the client sent that the app has not credited. The
bridge adds them up across the node, and when they pass `bufferBudget` it closes the connection
that has waited longest (a write the client has not taken, or credit the app has not returned),
holding most on a tie, and does so until the node is back under it; the reason is `budget`, and
`/health` shows `buffered` and `bufferEvicted` (closed for it since the node started). A
connection is closed from its own timer, within a second, since a socket may not be touched from
another connection's event; the bytes it queued are dropped at once. A reader that is only slow
is unharmed while the node is under the budget.

**Half-close.** The client's FIN becomes `{"t":"eof"}`; the WebSocket stays open so the app can
finish writing. The app ends a connection only by closing it: the bytes it wrote reach the
client first, then a FIN. A reset on either side closes the other with a reason.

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
  outbound connection, and what workerd keeps beside them). The cap and the unit's memory
  limit were first 1,000 and 256 MB, and are now 3,000 and 768 MB (the load trial, #5274), with `MemoryHigh` 700 MB: it throttles rather than kills, so it stays near the estimate until a soak shows the memory floor. **This unit needs a node of at least 2 GB**: the firewall's sets (about 90 MB per address family) and the kernel's structures sit outside its cgroup, so it does not fit in 1 GB (there: 2,000 and 512 MB). The
  default descriptor limit of 1,024 would have stopped a node near 250 connections, which is why
  the unit sets `LimitNOFILE`.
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

### Load trial on one machine (#5274)

**What this is, and is not.** The bridge ran as a plain `workerd serve` process on one shared
Apple-silicon Mac (12 cores, macOS), not on a node: no container runtime was available, so there
was **no** memory or CPU limit on it, and its cost is what `ps` and `lsof` report (resident set,
descriptors, CPU seconds over a window). The far end was the trial backend under workerd on the
same Mac, and the clients were one node process with real TLS. So memory and descriptors per
connection are real counts of this binary; **CPU is core-seconds on a fast core, not a vCPU**;
the app's side (Durable Object requests and duration) was **not** measured, since it is Cloudflare's
and bills there (the table above gives the estimate). The tool is `apps/tcp-bridge/load/`
(opt-in, never in the test gate). To keep the Mac usable it opens at most 2,000 connections between
waits for TIME_WAIT to fall under 1,000, never more than 4,000 at once, and stops below 25 % free memory. A reading it cannot take (TIME_WAIT, memory) or an option it cannot parse stops the run.

| check | result | method |
|---|---|---|
| 1,000 idle (signed in, in IDLE), held 60 s | bridge 184 MB, 4,013 descriptors, 0.5 % of a core, 0 failed | `idle` |
| 2,000 idle | 289 MB, 8,013 descriptors, 1.0 % | `idle` |
| 4,000 idle (the cap raised to 4,000 for the run) | 513 MB (peak 518; 533 on a rerun), 16,002 sockets, 1.5–2.7 %, 0 failed; the 4,001st refused `total` | `idle` |
| Memory per connection | 105–130 KB marginal on this Mac, 30 MB with nothing open (the 160 KB of the node trial above is the figure to size by: it is Linux, and counts kernel buffers) | `idle` |
| Greeting at 1,000–4,000 open | p50 32–39 ms, p95 60–79 ms (loopback, so no distance) | `idle` |
| After closing all 4,000 | connections gone in 0.4 s, descriptors back to the baseline only after about 15 s (workerd frees them when it collects), resident memory stays at its high-water mark (561 MB) | `idle` |
| 4 cycles of 1,000 opened and closed | resident memory 30 s after each close: 195, 215, 222, 233 MB; descriptors back to 16 each time. Growth slowing but not stopped in four cycles: **not shown to be a leak, not shown not to be** | `cycles` |
| 2,000 idle, one APPEND to the mailbox they all watch | all 2,000 told: p50 104 ms, p95 142 ms | `active` |
| 200 of 2,000 active, NOOP each second for 30 s | 5,996 commands, 0 failed, p50 1 ms; 3.8 % of a core; peak 333 MB against 304 idle | `active` |
| Two 15 MiB messages at once, appended and fetched | intact, 1.4 s; peak 388 MB (about +55 MB over idle); 0.5 core-seconds | `active` |
| Ten 200 KB messages at once | 3 s: slow because each APPEND tells the 2,000 idle sessions of the trial backend's single mailbox, not the bridge | `active` |
| A burst of 1,500 new connections to the greeting, 50 at a time | 611 a second, p50 85 ms, p95 106 ms; bridge 53 % of a core, the app 55 % | `rate` |
| A burst of 1,500 TLS handshakes, hung up at once | 1,317 a second, 72 % of a core: about 0.55 ms of CPU per handshake | `rate` |
| Node A (1,000) lost, node B (1,000) takes all, **planned stop** (drain, `* BYE`) | all 1,000 back and signed in on B in 1.4 s at most (p50 1.0 s), 0 failed; B peak 267 MB, 323 MB after, 8,018 descriptors, 58 % of a core | `takeover` |
| The same, **hard stop** (SIGKILL) | all back in 1.5 s at most (p50 1.4 s), 0 failed; B peak 285 MB, 349 MB after | `takeover` |
| The same with 1,500 each, planned | 3,000 on B: all back in 2.0 s at most, 0 failed; B 449 MB, 12,018 descriptors, 60 % of a core. (Run with an earlier version of the tool, before it refused more than 1,000 a node; the hard stop at 1,500 was not run, as it would have left 12,000 sockets in TIME_WAIT on the Mac) | `takeover`, earlier version |
| Per-source limit with the total at 4,000 | the 201st connection from one address refused `per-address`; after the 200 closed, the emptied rate bucket let 3–4 of 10 through and refused the rest `rate` | `limits` |

Each row's method names a scenario of `load/run.ts`. Two earlier runs are not used: a sustained
20-second `rate` run used up the Mac's outgoing ports (what the burst limit in the tool is for), and
its 233 failures were not diagnosed, so "no failures" below means none in the runs reported. Where one number is a rerun it says so.

**What limits first: memory, then CPU in a reconnect, never descriptors.**

- **Memory** is about 160 KB a connection plus 30 MB and, for messages in flight, about 30 MB per 15
  MiB message (bounded by the window, not by the message). At 3,000 connections that is about 600 MB.
  Resident memory is a high-water mark: it does not fall after a burst.
- **CPU** is nothing idle (1.5–2.7 % of a core at 4,000) and the whole cost of a reconnect: about
  0.9 ms of the bridge's CPU per new connection on this Mac, so 3,000 clients coming back at once
  take about 3 core-seconds here and, if a vCPU is twice as slow (not measured), about 6 s on a
  1-CPU node. That fits inside the 10-second upgrade limit with little room, and is why the cap
  should not go higher than 3,000 before it is measured on the node.
- **Descriptors** are four a connection: 16,000 at 4,000, plus those of connections just closed,
  which stay for about 15 s (3,000 were waiting right after the burst of 1,500 above). Inside the
  unit's 65,536 with room for about double.
- The runs reported showed no **bug** in the bridge: no connection closed by itself, none failed
  at any step, the total, per-source and rate limits held, and the frames stay bounded by the window.

**Proposed cap: 3,000 connections per node, MemoryHigh 640 MB, MemoryMax 768 MB, `LimitNOFILE`
unchanged.** Three thousand is 75 % of the most that was held (4,000), holds when one node takes
every connection of the other as long as the two together hold at most 3,000 (1,500 each), and
leaves room for the nodes' own clients' bursts. The memory is 3,000 × 160 KB + 30 MB + 60 MB for
messages = 570 MB, plus 25 % margin = about 710 MB, so 768 MB, on a 2 GB node with 1.2 GB left for
the system and anything beside it. On a 1 GB node (not run: derived by the same sum) the cap would be
2,000 with MemoryMax 512 MB. The change itself is a separate pull request.

#### Against a stranger: results on the same Mac (local, not on a node)

Run with `load/run.ts readers` and the unit and real-socket tests (`test/admission.test.ts`,
`budget.test.ts`, `hardening.test.ts`), on the Mac above: no memory limit, no container, the
clients and the stub app beside the bridge. **Not measured on a node.**

| check | result | method |
|---|---|---|
| 1,000 signed-in clients each ask for a 1 MiB message and never read it, budget **off** | the node holds up to a window each: bridge peak 452 MB (against 184 MB for 1,000 idle), and the clients' kernel buffers beside it. The ramp took about a minute and 560 were closed meanwhile (the 60-second stall limit, probably: not checked) | `readers --budget 0` |
| The same, budget 32 MB | at most 32 MB buffered at any reading (28.7 MB at 250 readers); 722–760 of the 1,000 closed for the budget, 0 failed to open; peak 312, 349 and 353 MB in three runs, and the same 353 MB after everything was closed (memory the process keeps, not memory in use) | `readers` |
| 20 clients doing their work beside them (a NOOP each second, 20 s to 30 s) | 0 failed, none closed, p50 2–3 ms, p95 5–11 ms; the same at 250 readers | `readers` |
| The same with the budget at 8 MB | peak 320 MB, no lower than at 32 MB: **the peak is not the buffered bytes**, so the budget bounds one part of the node's memory, not all of it | `readers --budget 8` |
| 1,000 clients that each fetch 256 KiB (nothing stuck) | 1,020 open, peak 202 MB | `readers --msg 256` |
| A source holding connections from many /64s of one /48 | a connection over the /48's count is refused `per-prefix` whichever /64 it comes from, another /48 is unaffected, and the /48's rate bucket empties across /64s (small numbers) | unit test |
| Connections not yet signed in | the share full from one source: the next from it is refused `pre-auth`, the signed-in connection's NOOP is answered; from another source, the oldest of the source holding most is closed to make room (and the simulation above) | real sockets (one source), unit |

So the budget does what it was made for: the live buffered bytes stay under it, the slowest are
closed and the others are not harmed. It does **not** keep the process under the old 256 MB unit
cap at 1,000 stuck readers on this Mac (312–353 MB peak), because resident memory also grows with
the traffic that went through (up to about 1 GiB of frames in the ramp against 256 MiB in the last row) and
the process keeps it; why was not found (allocator retention on macOS is the first suspect, and a
Linux node may differ). Read it as: under 768 MB at a third of the planned cap, by a wide margin,
and not under 256 MB; to be measured on the node with the same `readers` run (below).

**What one 2 GB node then carries** (the proposed 3,000, on hold with its own pull request, and
these limits; sizes from the rows above and the budget, **local, to be confirmed on a node**):

| | at the total of 3,000 | at today's 1,000 |
|---|---|---|
| connections not yet signed in, at most | 750 (25 %), the other 2,250 for signed-in | 250 and 750 |
| from one IPv4 address or IPv6 /64 | 200 at once, 120 a minute | the same |
| from one IPv6 /48 | 800 at once, 480 a minute | the same |
| memory | 3,000 × 160 KB + 30 MB, and the buffers bounded by the budget: 32 MB in place of the 60 MB for messages above: about 540 MB, against MemoryMax 768 MB | 160 KB × 1,000 + 30 + 32 = 222 MB, against 256 MB: **little room** with the budget on; the 1,000 stuck readers above peaked at 312–353 MB on the Mac, so do not lower the unit's 256 MB cap or raise the total beyond what the node runs show |

**How sure.** Descriptors per connection and the limits: high (counted, same binary, same code).
Memory per connection: medium: it is 105–130 KB here against 160 KB measured on Linux, and the
high-water mark after churn was seen for only four cycles. Failover time and CPU: low to medium: a
fast core, loopback to the app (no 0.4 s round trip to Cloudflare, which stretches a reconnect
by that much but costs no CPU), and the clients and the stub app shared the Mac with the bridge.

**To measure again on a real node** (Linux, the tool boots its own bridge and trial backend on loopback
there, so it opens no public port and touches nothing else; run it as an ordinary user, one run at a time):

```sh
pnpm install && pnpm --filter @substrat-run/tcp-bridge build && cd apps/tcp-bridge
ulimit -n 100000                       # this shell only
export LOAD_BRIDGE_WRAP="systemd-run --scope --quiet --unit=load-bridge -p MemoryMax=768M -p CPUQuota=100% --"
npx tsx load/run.ts idle --steps 1000,2000,3000 --hold 120
npx tsx load/run.ts active --n 2000
npx tsx load/run.ts rate
npx tsx load/run.ts takeover --n 1000 --mode planned
npx tsx load/run.ts takeover --n 1000 --mode hard
npx tsx load/run.ts cycles --n 1000 --rounds 8
npx tsx load/run.ts limits
npx tsx load/run.ts readers --n 1000 --budget 32      # then --budget 0 for what it saves; 3,000 where the cap allows
cat /sys/fs/cgroup/system.slice/load-bridge.scope/memory.peak   # while a scope is alive: what MemoryMax judges
```

Also: the same `idle` step with `--hold 3600` (a soak, for the memory floor), the firewall's own
suite on the node's kernel (`pnpm --filter @substrat-run/tcp-bridge test -- firewall`, which needs
root namespaces: the per-source and total counts at the new cap), and the app's side, which only the
TEST worker on Cloudflare can show: Durable Object requests and duration at each step, from its analytics.
On a 1-CPU node the clients and the trial backend compete with the bridge, so CPU reads high.

## 13. Open for phase 2

Before port 993 opens, on each node, none of which is done yet:

- [ ] The owner's yes on a public port 993 in the provider's firewall, a DNS name resolving to both
  nodes, and a public certificate (§3.1).
- [ ] The three units run on a real node: `tcp-bridge.service`, `tcp-bridge-firewall.service` and
  its timer installed and started, the firewall table seen loaded, the bridge seen refusing to
  start without the timer or with a `tcp-bridge.nft` the bridge's user could write, and restarted
  after an `nft flush ruleset`.
- [ ] `/etc/tcp-bridge` and `tcp-bridge.nft` owned by root and writable by root alone.
- [ ] A source seen forgotten in `conn4`/`conn6` once its connections close, on that kernel.
- [ ] Conntrack headroom beside the other services: the `ct count` rules turn on connection
  tracking for the whole network namespace if nothing had, so every other service's traffic then
  counts against `nf_conntrack_max`. Check it, or record it as chosen.
- [ ] The node's other rules let the handshake through as the table expects: an untracked SYN on
  the port is accepted (no rule drops `ct state untracked`), the client's ACK taken up as new is
  not dropped (no `ct state new tcp flags != syn drop`), and `nf_conntrack_tcp_loose` reads 1.
  Read, never changed: it holds for every service on the node. If those rules drop
  `ct state invalid`, a connection refused at its ACK leaves its request socket retransmitting
  SYN-ACKs for `tcp_synack_retries`, since the client's RST answering them has no entry: bounded by
  the backlog, and harmless.
- [ ] The firewall's sets measured on that kernel: the memory an entry takes in `conn4`/`conn6`
  (estimated at 180 bytes, so up to about 90 MB per family at 500,000), and the size kept or changed
  with the total (N4).
- [ ] workerd's full TLS handshakes per second per core measured. Nothing limits completed
  handshakes per source before the bridge sees them, since a rate limit before TLS would be spent by
  blind ACKs: if one source's 200 connections can saturate a core, limit the rate on a packet only a
  real peer sends, such as the client's first payload in an entry that has had a reply other than a
  RST.
- [ ] The firewall's total sized from a measured cost of a connection still in its TLS handshake in
  workerd, rather than from the bridge's 3,000 (sixteen sources at 200 fill 3,300 today), and
  `MemoryMax` raised if it needs room.
- [ ] The unit's hardening checked against workerd starting and serving, with
  `CAP_NET_BIND_SERVICE` for port 993 (`SystemCallFilter`, `RestrictAddressFamilies`, the
  capability set): the trial ran without it.
- [ ] The checks that the table is present compare its rules too, not only its name, so a flushed
  chain is found as a missing table is.
- [ ] One IPv6 /48 holds more /64s than the sets remember: a count per /48, a few times the
  per-source limit, so a /48 is one large source.

Later:

- Many names on one port: one address per name, or SNI selection in workerd.
- TLS passthrough to the app (certificates and keys on the Cloudflare side only), if the
  WebAssembly TLS cost per connection turns out acceptable.
- The real app's session and mailbox objects, and its app-specific passwords.
  The protocol half is `packages/imap-server`, written against the inbound contract and tested
  with a real client over an in-memory store; nothing deployed uses it.

## 14. One contract, two ways in: the bridge and Spectrum

Cloudflare Spectrum can now hand a TCP connection straight to a Worker's `connect()` handler
(`traffic_type: "worker"`, public beta since 19 November 2026). If the app's protocol code is
written against the bridge's WebSocket, moving to Spectrum would mean rewriting it. So it is
written against neither: there is one small **inbound-connection contract**,
[`src/inbound.ts`](../../apps/tcp-bridge/src/inbound.ts), and a host for each way in. Moving a
name from the bridge to Spectrum is then a change of DNS and configuration, not of protocol code
or of the mail client's settings, within the limits §14.3 lists. Spectrum is not bought or
enabled by this RFC; everything below about it is read from Cloudflare's documentation on
25 December 2026, and is held on workerd, whose `connect()` has the same shape.

### 14.1 The contract

Protocol code implements a handler, and the host calls it for each event:
`open` (greet here), `data` (bytes, split anywhere; the next call waits for this one), `end`
(the client half-closed), `drain` (the host is going away: say goodbye in the protocol's words),
`notify` (something the app published to a topic this connection subscribed to), and `timeout`
(the deadline it set has passed). The connection it is handed carries:

| field or call | what it is |
|---|---|
| `id` | 32 hex digits, the same in every log line of both hosts |
| `serverName` | the name the connection is for, **from configuration**: neither host sees TLS's SNI (§14.3) |
| `client` | address and port, and what vouches for them: the bridge's signature, or the socket's peer |
| `tlsEnded` | whether TLS was ended before the bytes reach the handler; no host can upgrade an inbound stream today, so a handler for a TLS port refuses `false` |
| `write` / `close(reason)` | bytes out, with back-pressure: `write` resolves when the host's window has room; close once written bytes are on their way, the reason logged and never sent. The server never half-closes, in IMAP or in SMTP submission |
| `deadline(ms)` | one timer per connection, kept by the host across a sleep, that calls `timeout`; how a handler bounds time before sign-in |
| `state` / `save(state)` | at most 8 KiB of JSON that survives a sleep |
| `hold()` / `release()` | keeps the handler object in memory while it holds unsaved bytes |
| `subscribe` / `unsubscribe` | topics the app publishes to (new mail, for IMAP IDLE) |
| `signedIn()` (optional) | the client has signed in; the bridge host tells the bridge, so the connection leaves the share it limits for those that have not (§7). Called once, right after a sign-in succeeds and before its OK; sent only if the upgrade offered it |
| handler `closed(c, reason)` (optional) | the connection has ended, for whatever cause. Both hosts call it **at most once**, after the last event. It is not a guarantee: an object or host that is lost calls nothing, so anything a handler counts from it (a session per account) is a claim with an **expiry of its own**, renewed while the connection lives. The bridge host marks "ended" in storage, so a close and an error that both arrive, or a wake, call it once |

The contract is push-shaped because only that shape survives a sleep: a handler that pulled with
`read()` would be holding a promise across the hibernation that ends it. Its one rule is
**anything not saved may be gone at the next event once nothing is held.** A host that never
sleeps keeps the handler in memory always, so the contract allows a sleep and never requires one.
The trial IMAP handler keeps its phase, user, IDLE tag, failure count and message count in
`save()`, and only a partial line or a literal in flight in fields, under `hold()`.

Left out on purpose: which host the connection came through (logged by the hosts, never given
to protocol code), an in-place TLS upgrade (neither host can do one; it returns with SMTP on 587
if a host ever can), and a server half-close.

### 14.2 The two hosts, and how they are held

- **The bridge's host**, [`host-websocket.ts`](../../apps/tcp-bridge/src/host-websocket.ts): in
  the session Durable Object, over the signed WebSocket of §4–§6. `save()` writes the WebSocket's
  attachment, which hibernation keeps; `hold()` is a pending interval timer, which keeps the
  object from hibernating (and, from compatibility date 2026-10-01, in memory for at most
  15 minutes, billed). The handler holds only while a command is incomplete: milliseconds for
  most, but as long as the upload for an APPEND. So an APPEND must arrive within those 15 minutes:
  the trial's limit of 20 MiB (`APPENDLIMIT`) needs about 23 KB/s, and a slower one ends as
  `state lost`. A real app advertises a limit its slowest expected client meets. Whether it holds is also in the attachment: an eviction can still come (a
  runtime update, memory pressure, those 15 minutes), and a wake that finds the handler was
  holding closes the connection as `state lost` rather than parse the rest of a literal as
  commands. Input is credited to the bridge once the handler has taken it, so a blocked handler
  stops the client within the window. The deadline is the object's alarm. A topic is a
  registration with the mailbox object, which calls the session back by RPC.
- **The `connect()` host**, [`host-socket.ts`](../../apps/tcp-bridge/src/host-socket.ts): in the
  Worker invocation Spectrum (or workerd) starts per connection. The invocation lasts as long as
  the connection, so nothing sleeps and `save()` is kept in memory. Back-pressure is the socket
  stream's own: the next read waits for the handler, and each write waits for the socket. The
  deadline is a timer in the invocation. A topic is a WebSocket the invocation opens to the mailbox object, which the mailbox accepts with
  hibernation and sends new-mail counts on.

One contract suite ([`test/contract.test.ts`](../../apps/tcp-bridge/test/contract.test.ts)) and
the IMAP suite with a real client library ([`test/imap.test.ts`](../../apps/tcp-bridge/test/imap.test.ts))
run unchanged over both, against the same trial handler: (a) through the bridge into a Durable
Object, (b) through workerd's own TLS socket into the backend's `connect()`, which is how
Spectrum calls it. In (a) the session behaves as if it **hibernated after every event that left
nothing held**: the handler object is dropped and rebuilt from saved state, and a test asserts
that it was. Taking the IMAP handler's `hold()` out fails two tests on (a) and none on (b),
which is the bug the simulation exists for. A further pair runs both at once: a client idling
through one host is woken by mail delivered through the other.

### 14.3 Where the two ways in differ

| | the bridge (on the region nodes) | Spectrum to a Worker | what the contract does |
|---|---|---|---|
| **who ends TLS** | workerd on the node, with the node's certificate (§3) | Pro and Business: nobody. "Spectrum does not terminate TLS for these applications", and `startTls()` on an inbound Spectrum socket "is not supported". Enterprise: `tls: flexible` ends it at the edge, and needs an advanced or custom certificate (Universal SSL is not supported) | `tlsEnded` is configuration on both. A stream with `tlsEnded: false` is ciphertext on port 993, and the IMAP handler refuses it. **Not hidden:** on Pro or Business, IMAP on 993 cannot be served by a Worker through Spectrum (§14.5) |
| **server name** | from the listener's port (§5); workerd shows no SNI | not exposed: the socket gives `remoteAddress` and `localAddress` only. An application is one hostname and one port, and several names may CNAME to one application only when they share its origin | `serverName` from configuration on both. Protocol code should find the tenant from the login (`user@domain`), never the server name, so the two behave alike |
| **client address** | in the signed claim, so the app can trust it | `remoteAddress`, "undefined when client address metadata is unavailable"; Proxy Protocol cannot be used with a Worker origin | `client.address` may be empty, and `vouchedBy` says which. Per-address limits: the bridge enforces them on the node; on Spectrum the app has only what `remoteAddress` gives |
| **proof of origin** | Ed25519 signature on the upgrade (§4) | nothing to verify: a `connect()` handler is reached only through Spectrum or a service binding (an HTTP `CONNECT` does not invoke it) | the hosts do it; the handler never sees either |
| **ports and plans** | any port the node's firewall opens (an owner's decision) | Free: none. Pro and Business: one TCP application per zone, one port each (so 993 *or* 465, not both). Enterprise: a paid add-on. No price is published for the Worker origin; Workers usage is billed separately. At most 10 Spectrum hostnames on Cloudflare-managed IPv4 per account; addresses are "not static" unless Enterprise | nothing to hide: configuration. **A limit:** a second protocol on the same zone needs Enterprise |
| **connection lifetime** | the node's limits (§7): idle 31 minutes; a release restart drains (§9) | no Spectrum idle timeout or maximum is documented, and no wall-time limit is listed for a `connect()` invocation. A Cloudflare runtime update gives connections up to 20 minutes and then ends them; what a Worker deploy does to an open Spectrum connection is not stated | the handler is told `drain` where a host knows it is going away: on the bridge always, on `connect()` only through an operator's `requestDrain()`. On Spectrum the connection may just end, and the client reconnects, as it does after a node dies (§12) |
| **sleep, and the cost of idling** | the session hibernates under the idle WebSocket: no duration billed, about $0.40 a month for 1,000 idle connections (§12) | a raw socket cannot hibernate: hibernation is documented for WebSockets only, and an open socket or an unfinished request keeps a Durable Object in memory. **A Durable Object holding the socket** would bill 128 MB for every second a client idles: about 324,000 GB-s per connection-month, so **about $4,000 a month for 1,000 idle connections**. **A Worker invocation holding the socket** bills CPU only ("no charge or limit for duration" on Workers Standard), and an idle connection uses none; the mailbox's side of the subscription WebSocket hibernates | the protocol state is the same on both; where it sleeps is the host's choice. So the `connect()` host keeps the connection **in the Worker invocation**, never handed to a Durable Object, though Spectrum allows handing it on by RPC. Whether a `connect()` invocation is also billed as a request, and what the Spectrum application itself costs, the documentation does not say |

### 14.4 Running both at once, and moving one name at a time

Both ways in are one app worker: it exports `fetch` (the bridge's signed upgrade, into a session
object) and `connect` (a Spectrum socket, served in the invocation), and both run the same
handler against the same mailbox objects. The mailbox publishes new mail to both kinds of
subscriber, so a client idling on one path is woken by mail delivered on the other (tested,
§14.2). Nothing is kept per connection that the other path would need: the state that matters is
the mailbox's.

The mail client's settings are a name and port 993, so a name moves by DNS alone:

1. **Before:** the name has A/AAAA records for both nodes (§2), and a certificate on each node
   (§3.1). Lower the records' TTL ahead of the move (to 300 s, say).
2. **Prepare Spectrum** for that name, without traffic: an application on port 993 whose origin
   is the app worker (`origin_worker_id` is the Worker's tag, not its name), `tls: flexible`,
   and an advanced or custom certificate for the name. Its `serverName` is configuration in the
   worker, as on the node. Check it by connecting to the application's own address.
3. **Move:** replace the name's A/AAAA records with the CNAME the application gives. New
   connections land on Spectrum as resolvers expire the old answer; open connections on the
   nodes carry on until the client closes them or the next release drains them.
4. **Watch** both sides' logs: the same connection ids, login outcomes and close reasons, with
   each host's `via` saying which path. When the nodes' `/health` shows no connections on the name's
   listener (its `listeners` map counts open connections per listener name) for a day, they
   serve nothing for it.
5. **The way back** is the same step reversed: put the A/AAAA records back. The bridge keeps
   running throughout, with its certificate renewed, for every name not yet moved and as the
   fallback for those that were. The Spectrum application can stay until the move is final.

Names move one at a time because each is its own record. On Pro and Business, all the names in a
zone share the zone's one TCP application, which is enough, since they share the one origin.

### 14.5 What the contract cannot hide

- **TLS on Pro and Business.** The Worker receives encrypted bytes it can neither decrypt nor
  upgrade, so IMAP on 993 through Spectrum needs Enterprise with `tls: flexible`. Without it,
  the only way is TLS ended in WebAssembly inside the Worker, with the certificate's key held on
  Cloudflare: a third host that presents `tlsEnded: true` to the same handler. Its cost per
  connection is the open question of §13.
- **No warning before a connection ends** on Spectrum, so no `* BYE`; the client sees a dropped
  connection and reconnects.
- **No client address** when Spectrum has none, and so no per-address limit in the app.
- **No server name** to tell names apart on one application.
- **The cost model**, which depends on where the connection idles (§14.3), and the parts of it
  the documentation leaves out: the price of the Spectrum application, and whether each
  `connect()` invocation is a billed request.
