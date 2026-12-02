# @substrat-run/connector-ics

The Substrat connector for a calendar's **secret iCal address**: Google Calendar, Outlook, iCloud,
or any service that publishes an iCalendar feed. Reads one calendar on a poll and lands its events
into a scope through the consuming app's own operation, in the provider-neutral calendar shape
(`calendarEventChange` in `@substrat-run/contracts`), the shape the Google connectors will land too.

Full documentation: **[substrat.net/connectors/ics](https://substrat.net/connectors/ics)**.

> **Registered with the control plane, not yet verified against a live feed.** The dashboard's
> door saves an address, and the control plane probes and sweeps it (`apps/control-plane/src/connectors.ts`).
> The package is tested against fixtures (`test/fixtures/`, Google-, Outlook- and iCloud-shaped
> feeds), and the whole flow, from the door through the pass to a reset address, runs through the
> registration on a synthetic feed (`apps/control-plane/test/ics-connection.test.ts`). No test
> calls a real feed.

## What it is

- **No OAuth.** The credential is the address itself (one field, `url`). It works until the person
  resets the address in their calendar's settings.
- **Treated as a key.** Sent only to its own host, by `GET` (`icsCredentialHosts`,
  D-81); the binding names no path, since every provider keeps the token there. No error, refusal, probe fact or sweep outcome carries it:
  `withoutAddress` is run over every message that leaves the package. `https://` and `webcal://`
  only; no IP literal, port, private-network name or embedded credentials.
- **Poll-only, read-only, and only what changed.** A pass sends `If-None-Match` /
  `If-Modified-Since`, so an unchanged calendar costs one `304`. A changed feed is parsed whole and
  each event is landed only when its fingerprint differs from what the scope was last handed; a
  delivered event the feed no longer carries lands as `removed`.
- **Recurrence as the source states it.** A series arrives once with its `RRULE`/`RDATE`/`EXDATE`
  lines; a moved or cancelled occurrence (`RECURRENCE-ID`) arrives as an event of its own naming
  its series. All-day events carry dates with an exclusive end. Time zones are read as IANA names,
  else from the feed's own `VTIMEZONE` (Outlook's Windows names), else as UTC with the zone listed.
- **A truncated feed deletes nothing.** Removals land only on a feed that parsed whole; a reset
  address (`404`, `410`, `401`, `403`) is a refusal, never an empty calendar.
- **Handed one connection per call** (D-73, #3377). `runIcsCall` serves `probe-candidate`, `probe`
  and `sweep` (one bound scope) over the one connector call contract, as Shopify's does.

## Limits

Read-only. Not real time: the calendar service refreshes the feed on its own schedule (Google can
be hours behind). No tasks: a feed carries none.
