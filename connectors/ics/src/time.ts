import { prop, props, type IcsComponent, type IcsProperty } from './ics.js';

/**
 * Dates and times as a feed writes them, made into the provider-neutral `calendarTime`.
 *
 * A DATE-TIME comes three ways (RFC 5545 §3.3.5): in UTC (`…Z`), in a named zone (`TZID=`), or
 * floating. A named zone is read, in this order:
 *
 * 1. as an IANA name, through `Intl` (Google and iCloud write `Europe/Stockholm`);
 * 2. from the feed's own `VTIMEZONE` of that name (Outlook writes `W. Europe Standard Time`, which
 *    `Intl` does not know, and always sends its definition beside it);
 * 3. otherwise as UTC, with the zone's name kept and the name listed in {@link IcsZones.unread},
 *    so a sync can say which zones it could not read rather than shift events silently.
 *
 * A floating time is read in the calendar's own zone (`X-WR-TIMEZONE`) when it names one, as
 * calendar apps do, and as UTC otherwise.
 */

/** The provider-neutral time, structurally (`calendarTime` in `@substrat-run/contracts`). */
export type CalendarTime = { date: string } | { dateTime: string; timeZone: string | null };

/** A value as written: a whole day, or a wall-clock time in a zone (`null`: floating). */
export type IcsWhen =
  | { kind: 'date'; /** Midnight of that day, as if UTC. */ dayMs: number }
  | { kind: 'dateTime'; /** The wall clock, as if UTC. */ wallMs: number; zone: string | null };

const DAY_MS = 86_400_000;
const pad = (n: number, w = 2): string => String(Math.abs(n)).padStart(w, '0');

/** Read a DATE or DATE-TIME value. `null` for one that is neither. */
export function icsWhen(p: IcsProperty): IcsWhen | null {
  const value = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (d) {
    const dayMs = Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!);
    return new Date(dayMs).getUTCDate() === +d[3]! ? { kind: 'date', dayMs } : null;
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!t) return null;
  const wallMs = Date.UTC(+t[1]!, +t[2]! - 1, +t[3]!, +t[4]!, +t[5]!, +t[6]!);
  if (Number.isNaN(wallMs) || new Date(wallMs).getUTCDate() !== +t[3]!) return null;
  return { kind: 'dateTime', wallMs, zone: t[7] === 'Z' ? 'UTC' : (p.params.TZID?.trim() || null) };
}

/** A DURATION (`P1D`, `PT1H30M`, `-P1W`), in milliseconds. `null` for one that does not parse. */
export function icsDurationMs(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m || value.trim() === 'P' || /T$/.test(value.trim())) return null;
  const ms = (+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * DAY_MS + (+(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + +(m[6] ?? 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

/** `+0100`, `-0500`, `+013000` → minutes east of UTC. */
function offsetMinutes(value: string): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const minutes = +m[2]! * 60 + +m[3]! + Math.round(+(m[4] ?? 0) / 60);
  return m[1] === '-' ? -minutes : minutes;
}

const WEEKDAYS: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

interface Observance {
  startWall: number;
  offsetFrom: number;
  offsetTo: number;
  rule: { month: number; day: { n: number; weekday: number } | { monthDay: number }; untilYear: number | null } | null;
  rdates: number[];
}

/** The day of month an RRULE's BYDAY names in that month: `2SU` the second Sunday, `-1SU` the last. */
function nthWeekday(year: number, month: number, n: number, weekday: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, month - 1, days)).getUTCDay();
  return days - ((last - weekday + 7) % 7) + (n + 1) * 7;
}

function observanceOf(c: IcsComponent): Observance | null {
  const start = prop(c, 'DTSTART');
  const when = start ? icsWhen(start) : null;
  const from = offsetMinutes(prop(c, 'TZOFFSETFROM')?.value ?? '');
  const to = offsetMinutes(prop(c, 'TZOFFSETTO')?.value ?? '');
  if (when === null || from === null || to === null) return null;
  const startWall = when.kind === 'date' ? when.dayMs : when.wallMs;
  let rule: Observance['rule'] = null;
  const rrule = prop(c, 'RRULE');
  if (rrule) {
    const parts = Object.fromEntries(rrule.value.split(';').map((kv) => kv.split('=') as [string, string]));
    const month = Number(parts.BYMONTH);
    const byday = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(parts.BYDAY ?? '');
    const monthDay = Number(parts.BYMONTHDAY);
    const until = /^(\d{4})/.exec(parts.UNTIL ?? '');
    if (parts.FREQ === 'YEARLY' && Number.isInteger(month) && month >= 1 && month <= 12) {
      const day = byday ? { n: Number(byday[1] ?? 1), weekday: WEEKDAYS[byday[2]!]! } : Number.isInteger(monthDay) ? { monthDay } : null;
      if (day) rule = { month, day, untilYear: until ? Number(until[1]) : null };
    }
  }
  const rdates = props(c, 'RDATE')
    .flatMap((p) => p.value.split(',').map((v) => icsWhen({ ...p, value: v })))
    .flatMap((w) => (w === null ? [] : [w.kind === 'date' ? w.dayMs : w.wallMs]));
  return { startWall, offsetFrom: from, offsetTo: to, rule, rdates };
}

/** When an observance takes over in `year`, in the wall clock it replaces. */
function onsets(o: Observance, year: number): number[] {
  const startYear = new Date(o.startWall).getUTCFullYear();
  const out = o.rdates.filter((r) => new Date(r).getUTCFullYear() === year);
  if (o.rule === null) {
    if (startYear === year) out.push(o.startWall);
    return out;
  }
  if (year < startYear || (o.rule.untilYear !== null && year > o.rule.untilYear)) return out;
  const day = 'monthDay' in o.rule.day ? o.rule.day.monthDay : nthWeekday(year, o.rule.month, o.rule.day.n, o.rule.day.weekday);
  out.push(Date.UTC(year, o.rule.month - 1, day) + (o.startWall % DAY_MS));
  return out;
}

/** A `VTIMEZONE`'s offset at a wall-clock time: the observance that most recently took over. */
function definedOffset(observances: readonly Observance[], wallMs: number): number {
  const year = new Date(wallMs).getUTCFullYear();
  let best: { at: number; offset: number } | null = null;
  for (const o of observances) {
    for (const at of [...onsets(o, year - 1), ...onsets(o, year)]) {
      if (at <= wallMs && (best === null || at > best.at)) best = { at, offset: o.offsetTo };
    }
  }
  if (best) return best.offset;
  // Before every observance: the earliest one's "from" is what held.
  const earliest = [...observances].sort((a, b) => a.startWall - b.startWall)[0];
  return earliest ? earliest.offsetFrom : 0;
}

const formatters = new Map<string, Intl.DateTimeFormat | null>();
function ianaFormatter(zone: string): Intl.DateTimeFormat | null {
  if (!formatters.has(zone)) {
    let f: Intl.DateTimeFormat | null = null;
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = null;
    }
    formatters.set(zone, f);
  }
  return formatters.get(zone)!;
}

function ianaOffsetAtUtc(f: Intl.DateTimeFormat, utcMs: number): number {
  const parts: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utcMs))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

/** The zones one feed's times are read in. */
export class IcsZones {
  private readonly defined = new Map<string, Observance[]>();
  /** Zone names this feed used that could not be read, so their times were taken as UTC. */
  readonly unread = new Set<string>();
  /** The calendar's own zone (`X-WR-TIMEZONE`), when it names one that can be read. */
  readonly calendarZone: string | null;

  constructor(calendar: IcsComponent) {
    for (const tz of calendar.components.filter((c) => c.name === 'VTIMEZONE')) {
      const id = prop(tz, 'TZID')?.value.trim();
      if (!id) continue;
      const observances = tz.components.filter((c) => c.name === 'STANDARD' || c.name === 'DAYLIGHT').flatMap((c) => observanceOf(c) ?? []);
      if (observances.length > 0) this.defined.set(id, observances);
    }
    const own = prop(calendar, 'X-WR-TIMEZONE')?.value.trim() || null;
    this.calendarZone = own !== null && this.offsetAt(own, 0) !== null ? own : null;
  }

  /** Minutes east of UTC that a zone keeps at a wall-clock time, or `null` for a zone it cannot read. */
  private offsetAt(zone: string, wallMs: number): number | null {
    const f = ianaFormatter(zone);
    if (f !== null) {
      const first = ianaOffsetAtUtc(f, wallMs);
      return ianaOffsetAtUtc(f, wallMs - first * 60_000);
    }
    const defined = this.defined.get(zone);
    return defined ? definedOffset(defined, wallMs) : null;
  }

  /** A value as the provider-neutral time. */
  render(when: IcsWhen): CalendarTime {
    if (when.kind === 'date') return { date: new Date(when.dayMs).toISOString().slice(0, 10) };
    const zone = when.zone ?? this.calendarZone;
    let offset = zone === null || zone === 'UTC' ? 0 : this.offsetAt(zone, when.wallMs);
    if (offset === null) {
      this.unread.add(zone!);
      offset = 0;
    }
    const wall = new Date(when.wallMs).toISOString().slice(0, 19);
    const suffix = offset === 0 ? 'Z' : `${offset < 0 ? '-' : '+'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
    return { dateTime: `${wall}${suffix}`, timeZone: zone };
  }
}

/** When a time starts, in ms since the epoch — what an end is held to. */
export function instantOf(t: CalendarTime): number {
  return 'date' in t ? Date.parse(`${t.date}T00:00:00Z`) : Date.parse(t.dateTime);
}

/** A whole day later or earlier. */
export function addDays(when: Extract<IcsWhen, { kind: 'date' }>, days: number): IcsWhen {
  return { kind: 'date', dayMs: when.dayMs + days * DAY_MS };
}
