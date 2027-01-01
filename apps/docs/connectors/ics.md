# iCal calendar (secret address)

Reads one calendar from its **secret iCal address** and lands its events into a scope through the
consuming app's own operation, in the **provider-neutral calendar shape**. Google Calendar, Outlook
and iCloud all publish such an address, so this is the cheapest way to bring a calendar in: no
OAuth, no app review by Google or Microsoft, and it works for a plain Gmail account.

::: warning Not yet verified against a live feed
The connector is registered with the platform and the dashboard offers its door. The whole flow
below, from pasting the address to reconnecting after a reset, has been run through the platform's
own code, but only against synthetic feeds shaped like Google's, Outlook's and iCloud's, never a
live one.
:::

## At a glance

| | |
|---|---|
| **Provider** | Any iCalendar feed: Google Calendar, Outlook, iCloud |
| **Category** | Calendars |
| **Status** | **Registered, flow verified on synthetic feeds, not yet against a live one** — poll-only, read-only |
| **Package** | `@substrat-run/connector-ics` — private until its first release |
| **Credential** | The secret address itself, one field (`url`) |
| **Consumes** | *nothing* — this connector answers no event |
| **Lands** | `calendarEventChange` from `@substrat-run/contracts`, one event per call |

## The address is a key

Whoever holds a secret iCal address can read every event in that calendar, until its owner resets
the address. The platform treats it as a credential:

- it is stored as the connection's secret and **never shown again** after it is saved;
- it is sent only to its own host, by `GET`. The platform's credential guard watches every request
  the connector makes, and one that would carry the address to any other host is logged, or refused
  where the guard is enforcing. The guard's record of where an address may go names its host alone,
  never its path, since that is where the token is;
- no error, sweep outcome, probe answer or log line repeats it. A failure names what went wrong
  ("the calendar address answered 404"), never the address;
- only `https://` and `webcal://` addresses are accepted, and never one naming an IP address, a port,
  a private network name or a user name and password.

**To revoke access, reset the address** in the calendar's settings (below). The connection then
fails its next pass with a refusal, and you paste the new address to reconnect.

## Where to find the secret address

### Google Calendar

1. Open [Google Calendar](https://calendar.google.com) on a computer, and open **Settings** (the
   gear icon).
2. Under **Settings for my calendars** on the left, pick the calendar.
3. Open **Integrate calendar**, and copy **Secret address in iCal format**. It ends in
   `/basic.ics`. Do not use the *Public address*, which only works for a calendar made public.

**Reset** is next to the address. In a Google Workspace organisation, an administrator can turn
secret addresses off; the field is then missing.

### Outlook (Microsoft 365 and Outlook.com)

1. In Outlook on the web, open **Settings › Calendar › Shared calendars**.
2. Under **Publish a calendar**, pick the calendar and **Can view all details**, then **Publish**.
3. Copy the **ICS** link (not the HTML link).

**Reset links** or **Unpublish** on the same page revokes it. An organisation may have publishing
turned off.

### iCloud

1. In the Calendar app on a Mac or iPhone, or at [icloud.com/calendar](https://www.icloud.com/calendar),
   open the calendar's sharing settings.
2. Turn on **Public Calendar**, and copy the link. It starts with `webcal://`, which is accepted as
   it is.

iCloud calls it public: anyone with the link can read it. Turning **Public Calendar** off revokes
it, and turning it on again makes a new link.

## Connecting a calendar, step by step

What a person does and what they see. The platform runs this whole flow, through its own routes
and its own connector pass, on a synthetic feed.

1. **Paste the address.** In the dashboard, open the app's **Integrations**, pick **Calendar (iCal
   address)**, and paste the address into **Secret address in iCal format**. Before anything is
   stored, the platform fetches the feed once:
   - an address that answers with a calendar is saved, and the answer names the calendar
     (`Team calendar`), never the address;
   - a reset or mistyped address (the service answers `404`) is refused with *the calendar address
     answered 404*, and nothing is stored;
   - an address the platform will not call (a private network name, an IP address, a port) is
     refused before anything is sent.
2. **Test connection** fetches the feed again and shows the calendar's name, the service, and how
   many events it holds. The stored address is shown as `https://calendar.google.com/••••••••`
   from then on, and the connection's allowed host as `calendar.google.com`, `GET` only.
3. **The first pass.** On the platform's next pass (it runs every 15 minutes), it gives the app the permission its
   version declares for iCal (`calendar:record`) on each install, binds the calendar there, and lands
   every event through the app's operation. The binding then reads as caught up, with nothing
   stalled or skipped.
4. **Later passes.** A pass sooner than 30 minutes after the last does nothing. A due pass on an
   unchanged calendar is one request the service answers `304`, and nothing lands. After a change,
   only what changed lands: an edited event as an `upsert`, a new one as an `upsert`, a deleted one
   as `removed`.
5. **The address is reset.** The next pass fails, and the app's **Failures** view says *the calendar
   address answered 404: it was reset, removed or is not a secret address — copy the secret address
   in iCal format again and reconnect*, with a reference. **Test connection** reports the same
   refusal (*answered 404*).
   Nothing lands and nothing is removed.
6. **Reconnect.** Paste the new address into the same door. It replaces the old one on the same
   connection, and the binding stays. The next pass reads the new address and lands only what
   changed while it was failing.

At no step does the address appear in an answer, the console, a stored record of the pass, a
landed event, the sweep ledger, a failure row or a log line.

## What a connection checks

**Test connection** fetches the feed once and answers the calendar's name (`X-WR-CALNAME`), the
service, and how many events it holds (how many repeat, how many are changed occurrences). A reset
or wrong address is a refusal; a server that fails is reported as inconclusive. Pasting the new
address after a reset replaces the old one on the same connection, and its bindings stay.

## What lands

One `calendarEventChange` per call, through the operation the binding names:

```ts
connections: [
  { provider: 'ics', operation: 'calendar/record-event', permission: 'calendar:record' },
],
```

- **`upsert`** — the event as it stands: `title`, `description`, `location`, `start` and `end`,
  `allDay`, `status` (`confirmed`, `tentative`, `cancelled`), `webUrl` when the feed gives a link,
  and `modifiedAt`. Keyed by `eventId`; delivered at least once, so a second delivery of the same change
  changes nothing and emits no second event.
- **`removed`** — a delivered event is no longer in the feed.

How the feed's facts are read:

- **A recurring event arrives once**, with its rules in `recurrence` exactly as the feed states them
  (`RRULE`, `RDATE`, `EXDATE` lines). Occurrences are not expanded; an app that shows them expands
  the rules over the window it shows.
- **A moved or cancelled occurrence** arrives as an event of its own, `eventId` `<uid>#<start>`, with
  `seriesId` naming the series and `originalStart` the occurrence it replaces. A cancelled one has
  `status: 'cancelled'`.
- **An all-day event** has dates (`{ date: '2026-12-24' }`), and its `end` is the day after the last
  day.
- **A timed event** has an instant with its offset and the zone the feed placed it in
  (`{ dateTime: '2026-12-03T09:15:00+01:00', timeZone: 'Europe/Stockholm' }`). IANA zone names are
  read directly. Outlook's Windows zone names (`W. Europe Standard Time`) are read from the zone
  definition the feed carries. A time with no zone is read in the calendar's own zone. A zone that
  can be read none of these ways is read as UTC, and the pass names it.

## How syncing works

The platform polls each connection every 30 minutes, once for each scope it is bound to. Each pass
fetches the feed with `If-None-Match` and `If-Modified-Since`, so an unchanged calendar costs one
short answer. A changed feed is read whole, and only the events that differ from what the
scope was last handed are landed. A long calendar's first pass is spread over several, 500 changes
at a time.

- **A cut-off download deletes nothing.** Events are reported removed only from a feed that was read
  to its end.
- **One event never holds the calendar.** An event your operation refuses is tried on three passes,
  then skipped until it changes; the rest keep landing.

## Limits

- **Read-only.** Nothing is written back to the calendar.
- **Not real time.** The calendar service decides how often the feed is refreshed. Google's can be
  hours behind a change.
- **No tasks.** Google Tasks and Microsoft To Do are not in these feeds. The neutral `taskChange`
  shape is ready for the connectors that will read them.
- **One calendar per app, or per scope.** An app holds one calendar address, and pasting another
  replaces it. A scope that needs a calendar of its own connects its own address, which lands in
  that scope alone.
