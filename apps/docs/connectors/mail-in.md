# Inbound mail

Gives a scope an **email address** that people forward mail to — a supplier's invoice, a
signed form, a support question — and lands each message in the app through an operation the
app declares, with its attachments stored as files. It is opt-in per address: nothing receives
mail until a scope asks for an address, and an address only ever delivers into the one scope it
was made for.

## At a glance

| | |
|---|---|
| **Provider** | the platform itself — Cloudflare Email Routing on `in.substrat.run` |
| **Category** | Mail, inbound |
| **Status** | **Built**; receiving on `in.substrat.run` starts once Email Routing is switched on for that subdomain, with one rule for `mail@in.substrat.run` and subaddressing on |
| **Package** | `@substrat-run/connector-mail-in` (runs on the platform; you install nothing) |
| **Address** | `mail+<app>-<random>@in.substrat.run`, one per scope, rotatable and revocable |
| **Lands** | through your declared operation, as the address's own connection |

## Declaring where mail lands

Mail lands through **one operation your app names**, holding **one key**. Declare it in the
module's manifest beside any other connection landing:

```ts
connections: [{ provider: 'mail-in', operation: 'docs/receive-mail', permission: 'docs:receive-mail' }]
```

The key appears in your `PERMISSIONS.md` like any other, so who may write mail into your app is
part of the permission diff a reviewer reads. When a scope gets an address, that address — and
nothing else — is granted the key, on that scope only.

The operation is invoked with a `mailInChange` (from `@substrat-run/contracts`), one change per
call:

- **`message`** — the message arrived: who it is from, the subject, the date, the threading
  headers, the text body (cut at 64 KiB, and it says so), how the sender authenticated, and a
  list of its attachments. Answer `{ entity }` — an attachment target in your model — and each
  attachment's bytes are stored on that entity.
- **`attachment`** — one file's bytes are stored, as `attachment`, on the entity you named.

```ts
const receiveMail: OperationHandler = async (ctx, raw) => {
  assertAllowed(await ctx.check(PERM.receiveMail));
  const change = mailInChange.parse(raw);
  if (change.change === 'message') {
    const id = upsertDocumentFor(ctx, change.messageId, change.subject);   // keyed by messageId
    return { entity: { entityType: 'document', entityId: id } };
  }
  if (change.change === 'attachment') recordFile(ctx, change.messageId, change.attachment);
  return {};
};
```

Delivery is **at least once**: key what you write on `messageId` (and the attachment's `index`),
and the same change arriving twice does nothing new. The entity you answer with must be an
attachment target your declared key can write, because the files are stored as the address, not
as a person.

Who did it, on the event log, is the address's connection — never the person who asked for the
address.

## Keeping the original message

The `message` change carries the headers and the text body, and once delivered the platform
deletes its copy. To keep the message exactly as it arrived — the HTML body, inline images,
every header — ask for it in the answer:

```ts
return { entity: { entityType: 'document', entityId: id }, raw: true };
```

The original's bytes are then stored on that entity as `message.eml` (`message/rfc822`), and a
third change follows, before any `attachment` change:

- **`raw`** — the original message is stored, as `attachment`, on the entity you named.

Handle it beside the other two, in the same operation. Name each change you handle, as the
samples here do: since `raw` joined the union, a handler that reads `change.index` after ruling out
only `message` no longer compiles, even if it never asks for the original.

```ts
if (change.change === 'raw') recordOriginal(ctx, change.messageId, change.attachment);   // keyed by messageId
```

It is at least once like the others: key it on `messageId`. Answer without `raw` and nothing
changes — no original is stored and no `raw` change arrives. `raw: true` needs an `entity` to land
on: answered without one, the delivery fails and is retried, and it dead-letters if the answer
never names one, so the original is not deleted unnoticed.

## Getting an address

**From the dashboard.** An installed app that declares a mail-in landing shows an **Inbound email**
card under Settings → Integrations. There a team owner or admin gets the address, copies it, sets
who may send, replaces it, or turns it off, and sees what it has received: delivered, waiting,
refused and failed counts, and why the last message was refused. The address is shown only to those
who may manage integrations, since whoever has it can send mail into the app.

**From the app itself**, when it offers its own settings screen. Request, rotate or give up the address
from your operation, after its own check:

```ts
import { assertAllowed, requestMailInAddressChange } from '@substrat-run/kernel';

assertAllowed(await ctx.check(PERM.manageMailIn));
const requestId = requestMailInAddressChange(ctx, { action: 'request', allowlist: ['@supplier.example'] });
```

`request` gives the scope an address, or answers the one it has. `rotate` replaces it — the old
address is refused from then on, and mail it had accepted but not yet delivered moves to the new
one. `revoke` gives it up.

The platform runs it once the operation commits, and tells the app with a `mail-in.address-applied`
event (or `mail-in.address-refused`, with the code) naming `requestId`. The event says whether the
app holds an address afterwards, never the address. Show it by reading it with
[`mailInAddress`](/reference/vertical-host#mailinaddress-request) from the app's worker, after your own
operation has checked who asks:

```ts
import { mailInAddress } from '@substrat-run/vertical-host';

await scope.invoke('docs/manage-mail-in', {});   // your ctx.check
const address = await mailInAddress({ controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId });
```

The answer carries counts (received, delivered, refused, waiting) for a settings screen to show; it
never names who the mail came from. The call must come from the app's worker, not from inside a Durable
Object, where nothing shows which scope is asking.

The allowlist is kept with the address, on the platform's side. Your app's record of the request
(`ctx.platformRequests`) holds it only until the platform has acted on it; after that the record says
what was asked (`action`) and that the list was cleared, never the addresses in it.

## Who may send

Cloudflare already refuses mail that fails the sending domain's DMARC policy, and mail that
passes neither SPF nor DKIM. With no allowlist, that is the whole check: anyone who knows the
address can send to it, which suits an address you hand out to suppliers.

An **allowlist** narrows it to named senders — whole addresses, or `@domain` for anyone there.
Then a name in the `From:` line is not enough, since anyone can write one: the sender must be
**proven**, by DMARC (or an aligned DKIM signature) for the `From:` address, or by SPF for the
envelope sender. For the "forward my own invoices" case, put your own addresses on the list, and
a leaked address becomes close to useless; [Forward from Gmail](#forward-from-gmail) says how that
works for an automatic forward.

Everything refused is refused while the sending server waits, so the sender gets a bounce and
nothing is stored: an address that does not exist, one that was revoked, a message over 25 MiB,
a sender the allowlist does not admit, and mail past the address's limits (below). An unknown and
a revoked address get the same answer.

## Forward from Gmail

Gmail can forward new mail to the address on its own, with a filter, and no Google sign-in or
token is involved. Only mail that arrives after the filter is set is forwarded; nothing already in
the mailbox is.

1. **Get the address** on the app's Inbound email card, and copy it.
2. **Add it in Gmail** under Settings → Forwarding and POP/IMAP → *Add a forwarding address*.
   Gmail sends a confirmation to the address with a code.
3. **Read the code on the card.** The platform recognises Gmail's confirmation and keeps it on the
   address instead of delivering it into your app: the card shows the code and the Gmail address
   that asked, and an app reading [`mailInAddress`](/reference/vertical-host#mailinaddress-request)
   finds them as `forwardingConfirmation`. Type the code into Gmail. The link in the message is
   never shown or followed; only the code is kept.
4. **Make a filter** (Settings → Filters and blocked addresses → *Create a new filter*), for example
   `has:attachment from:(@supplier.example) OR subject:invoice`, and choose *Forward it to* the address.

The confirmation is recognised only when it is **proven** to come from Google: its `From:` is
`forwarding-noreply@google.com` and Cloudflare found google.com's DMARC or a DKIM signature by
google.com. That is how it gets past an allowlist that does not name Google. A message that only
looks like one is judged like any other mail: refused by an allowlist, or delivered into your app as
an ordinary message when the address has none.

**The allowlist with a forward.** An automatic forward keeps the original sender in the `From:`
line, so listing the supplier works when its own DKIM signature survives the forward, as it does
when Gmail forwards the message unchanged. To admit everything your own mailbox forwards, list your
own address, `me@gmail.com`: Gmail sends a forward from your subaddress (`me+caf_=…@gmail.com`),
proven by SPF, and an entry for a whole address also admits its `+` subaddresses on the envelope
sender. The same holds for a Google Workspace mailbox on your own domain.

## Abuse limits

Each address accepts at most **60 messages an hour** and **250 MiB a day** (summed over the raw
messages, UTC hours and days). Past either, mail is refused at SMTP time until the hour or the day
turns, with a bounce that asks the sender to try again later. They are there for an address that
leaks: Email Routing puts no rate on inbound mail of its own, so without them anyone holding an
address with no allowlist could fill your app with mail.

They are judged last, after the address and the sender have passed, so the bounce tells a sender
nothing that accepting the mail would not. A message sent again with the same `Message-ID` is not
counted twice. Refusals show in the address's counts, with the reason (`rate-limited` or
`over-daily-volume`).

## The flow

1. Email Routing on `in.substrat.run` hands the message to the platform.
2. The address is looked up, the sender checked and the address's limits counted; anything
   refused is refused here, at SMTP time.
3. The message is stored and recorded as waiting, keyed on its `Message-ID` (or its bytes when
   it has none). The same message sent again is accepted and not stored twice.
4. Delivery runs straight away: the message is parsed, the `message` change lands, then the
   original and its `raw` change when you asked for it, then each attachment's bytes and its
   `attachment` change. Progress is kept after every step.
5. A delivery that fails is retried with backoff by the platform's connector pass (every 15
   minutes), resuming where it stopped. After eight attempts the message is set aside as
   dead-lettered and kept for an operator.
6. Once delivered, the platform deletes its copy: the message lives in your app, as your app
   chose to keep it.

## Limits

| | |
|---|---|
| Message size | 25 MiB, refused at SMTP time above it |
| Messages per address | 60 an hour, refused at SMTP time above it |
| Bytes per address | 250 MiB a day, refused at SMTP time above it |
| Attachments landed per message | 20 (the rest are listed on the `message` change, not stored) |
| Text body carried | 64 KiB, `textTruncated: true` above it |
| HTML body | not on the `message` change (`hasHtml` says whether there was one); it is inside the original when you answer `raw: true` |
| Allowlist | 20 entries |

## What's missing

- **Replaying a dead-lettered message** is an operator's act with no button: the message is kept,
  but nothing re-queues it yet.
- **Previews and forks** cannot have an address — they cause no outbound effects, and an address
  would let one receive the tenant's real mail.
