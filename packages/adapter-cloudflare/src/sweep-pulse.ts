/**
 * The liveness pulse of a sweeper (`schedulePulseDue`): "this scope's sweeper reached it at <at>", and
 * nothing else. It used to be a `_substrat_sweep_runs` row, which is one insert and one retention delete,
 * each touching the table's five indexes, for a value that is read as `max(at)`. It is one key-value
 * entry per scope now, `pulse:<scopeId>`: one row, no index, rewritten only when the held value is older
 * than `PULSE_REFRESH_MS`, so a scope pulsing twice in a window (an older adapter does) writes once.
 *
 * Readers see it as the row it replaced: `listSweepRuns` merges each entry in as a `skipped` schedule
 * row with no error, its id the floor of the stamp's own instant so newest-first order holds against the
 * real rows around it. A scope the sweeper has lost keeps the entry it last wrote, which ages like any
 * row, so it reads silent after the same thirty minutes. An entry older than the sweep-run retention is
 * dropped by `prunePulses`, as its rows were.
 */
import { SWEEP_RUN_RETENTION_DAYS, ulidFloor } from '@substrat-run/kernel';

export const PULSE_KEY_PREFIX = 'pulse:';
/** A held stamp younger than this is left alone: the pulse repeats every ten minutes, and an older adapter sends two a window. */
export const PULSE_REFRESH_MS = 8 * 60_000;

/** What the stamp holds: enough to answer a sweep-runs read as the row it stands for. */
export interface PulseStamp {
  at: string;
  unit: string;
  tenantId: string | null;
  scopeId: string;
  vertical: string | null;
  version: string | null;
  operation: string | null;
}

export interface PulseRow {
  kind: string;
  unit: string;
  outcome: string;
  tenant_id: string | null;
  scope_id: string | null;
  vertical: string | null;
  version: string | null;
  operation: string | null;
  error: string | null;
  at: string;
}

/** A sweep-run row that is only a pulse: a schedule that was not due, with nothing to say about it. */
export const isPulse = (row: Pick<PulseRow, 'kind' | 'outcome' | 'error' | 'scope_id'>): boolean =>
  row.kind === 'schedule' && row.outcome === 'skipped' && row.error == null && row.scope_id != null;

/**
 * Hold the pulse. True when it wrote. False when:
 * - it is not newer than the held one (a pulse arriving late, from whichever version, never moves the
 *   stamp back or makes a sweeper that has gone quiet look alive);
 * - the held one is under `PULSE_REFRESH_MS` old and names the same vertical and version (a move to
 *   another vertical or version replaces the value at once);
 * - the scope is not in the directory, or is reaped (`scopeLive`, asked only when a write is due).
 */
export function recordPulse(kv: SyncKvStorage, row: PulseRow, scopeLive: () => boolean): boolean {
  const key = PULSE_KEY_PREFIX + row.scope_id;
  const held = kv.get<PulseStamp>(key);
  if (held) {
    const age = Date.parse(row.at) - Date.parse(held.at);
    if (age <= 0) return false;
    if (age < PULSE_REFRESH_MS && held.vertical === row.vertical && held.version === row.version) return false;
  }
  if (!scopeLive()) return false;
  kv.put<PulseStamp>(key, {
    at: row.at,
    unit: row.unit,
    tenantId: row.tenant_id,
    scopeId: row.scope_id!,
    vertical: row.vertical,
    version: row.version,
    operation: row.operation,
  });
  return true;
}

export interface PulseQuery {
  kind?: string;
  unit?: string;
  outcome?: string;
  tenantId?: string;
  scopeId?: string;
  vertical?: string;
  connectionId?: string;
  since?: string;
  until?: string;
  cursor?: string;
  order?: 'asc' | 'desc';
  limit?: number;
}

/** The held pulses a query asks for, as sweep-run entries, in the order and window it asks. */
export function pulseEntries(kv: SyncKvStorage, query: PulseQuery): Record<string, unknown>[] {
  if (query.kind !== undefined && query.kind !== 'schedule') return [];
  if (query.outcome !== undefined && query.outcome !== 'skipped') return [];
  if (query.connectionId !== undefined) return [];
  const stamps: PulseStamp[] = [];
  if (query.scopeId !== undefined) {
    const one = kv.get<PulseStamp>(PULSE_KEY_PREFIX + query.scopeId);
    if (one) stamps.push(one);
  } else {
    for (const [, v] of kv.list<PulseStamp>({ prefix: PULSE_KEY_PREFIX })) stamps.push(v);
  }
  const desc = (query.order ?? 'desc') === 'desc';
  const out = stamps
    .filter((s) =>
      (query.unit === undefined || s.unit === query.unit) &&
      (query.tenantId === undefined || s.tenantId === query.tenantId) &&
      (query.vertical === undefined || s.vertical === query.vertical) &&
      (!query.since || s.at >= query.since) &&
      (!query.until || s.at < query.until))
    .map((s) => ({
      // The instant, then the scope's own random half: every scope of a pass shares the pass's `at`, and a
      // cursor over ids needs each stamp its own.
      id: ulidFloor(Date.parse(s.at)).slice(0, 10) + s.scopeId.slice(-16).toUpperCase().padStart(16, '0'),
      kind: 'schedule', unit: s.unit, outcome: 'skipped', tenantId: s.tenantId, scopeId: s.scopeId,
      vertical: s.vertical, version: s.version, operation: s.operation, connectionId: null, error: null,
      elapsedMs: null, eventType: null, observedAt: null, platformRequests: null, at: s.at,
    }))
    .filter((e) => !query.cursor || (desc ? e.id < query.cursor : e.id > query.cursor));
  out.sort((a, b) => (a.id === b.id ? 0 : (a.id < b.id) === desc ? 1 : -1));
  return out;
}

/** Real rows and pulses in one list, in the order asked and cut to `limit`. */
export function mergePulses<T extends { id: string }>(rows: T[], pulses: T[], query: PulseQuery): T[] {
  if (pulses.length === 0) return rows;
  const desc = (query.order ?? 'desc') === 'desc';
  const all = [...rows, ...pulses].sort((a, b) => (a.id === b.id ? 0 : (a.id < b.id) === desc ? 1 : -1));
  return query.limit === undefined ? all : all.slice(0, query.limit);
}

/**
 * Drop the stamps older than the sweep-run retention, as the rows they replace would be, and those of a
 * scope the directory no longer holds (or has reaped) once the stamp is an hour old: a live scope's is
 * renewed every ten minutes, so the lookup is made only for a stamp that has stopped being renewed.
 * Reads only; nothing is written when nothing is dropped.
 */
export function prunePulses(kv: SyncKvStorage, nowMs: number, scopeLive: (scopeId: string) => boolean): number {
  const horizon = new Date(nowMs - SWEEP_RUN_RETENTION_DAYS * 86_400_000).toISOString();
  const hour = new Date(nowMs - 3_600_000).toISOString();
  const gone: string[] = [];
  for (const [k, v] of kv.list<PulseStamp>({ prefix: PULSE_KEY_PREFIX })) {
    if (v.at < horizon || (v.at < hour && !scopeLive(v.scopeId))) gone.push(k);
  }
  for (const k of gone) kv.delete(k);
  return gone.length;
}
