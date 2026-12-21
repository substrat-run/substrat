import type { CostDay, MeterDay, PlatformActorId, RequestDay } from '@substrat-run/contracts';
import {
  COST_ROLLUP_LIMIT_DEFAULT,
  COST_ROLLUP_LIMIT_MAX,
  METER_DAYS_LIMIT_DEFAULT,
  METER_DAYS_LIMIT_MAX,
  REQUEST_ROLLUP_LIMIT_DEFAULT,
  REQUEST_ROLLUP_LIMIT_MAX,
  costDayKeyAfter,
  costDayKeyOf,
  costDayOfRow,
  costDayTotaller,
  directoryLakeWindowStart,
  meterDayOfRow,
  requestDayOfRow,
  type CostDayKey,
  type CostDayRow,
  type CostDayTotals,
  type CostDayTotalsFilter,
  type CostScope,
  type HostAdmin,
  type MeterDayRow,
  type RequestDayRow,
} from '@substrat-run/kernel';
import { directoryLakeReadsFor, queryDirectoryLake, type DirectoryHistoryDeps, type DirectoryLakeFilter, type DirectoryLakeRecord } from './directory-lake-reads.js';
import type { LakeQueryEngine } from './lake-gateway.js';

/**
 * K-70: the day-keyed rollups (request days, cost days, meter days) read across the directory's window,
 * so the directory may keep the window alone. The same four reads as the host's, answered the same way:
 *
 * - from a day inside the window, or with no lake or the switch `off`: the host's read, unchanged;
 * - from an older one, switched `on`: the days before the window from the lake, the rest from the host;
 * - `compare`: the host answers, and the days before the window are also read from the lake, a difference
 *   reported.
 *
 * **Which of a day's lake rows count.** A request or cost day that is read again replaces its rows whole,
 * and the lake, which takes no deletes, then holds the rows of both reads. The day ledger stays in the
 * directory, one row a day for the whole platform, and says when the day was last read: only rows captured
 * since then are the day's (`READ_SLACK_MS`). A day the ledger calls unread has none.
 *
 * **A cost row that found its scope later.** Recording a scope's object gives the stored rows of that object
 * their scope, which is part of their key, so the lake holds both. An object's use of one dimension is one
 * row a day: the one captured last (`withoutReattributed`).
 *
 * **A day that came back short is refused.** The ledger also says how many rows the day has, so a read of
 * the whole platform counts them and throws on a difference: a low bill reads exactly like a right one. A
 * read of one tenant cannot count, and rests on the census that went before the prune.
 *
 * Build usage has no read here: its one reader is a tenant's last 30 days, which the window holds.
 */
export type RollupReads = Pick<HostAdmin, 'listRequestDays' | 'listCostDays' | 'sumCostDays' | 'listMeterDays'>;

/** One lake page, and how many days of a platform-wide sum are read at once. */
const PAGE = 1_000;
const DAYS_IN_FLIGHT = 4;
/** The ledger's time is the pass's clock and a row's the directory's. A day is read again an hour later at the soonest. */
const READ_SLACK_MS = 60_000;

type RollupDataset = 'request_days' | 'cost_days' | 'meter_days';
/** A day's ledger row: when it was last read, and how many rows that read left. */
interface LedgerDay { day: string; readAt: string; rows: number | null }
interface DayFilter { tenantId?: string | undefined; scopeId?: string | undefined; since?: string | undefined; until?: string | undefined; limit?: number | undefined }

const dayAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
const earlierDay = (a: string | undefined, b: string): string => (a !== undefined && a < b ? a : b);

/**
 * A day's cost rows without those a later version replaced under another key, in their order. The versions
 * are not beside each other in it, so this takes the whole day.
 */
function withoutReattributed(day: readonly DirectoryLakeRecord[]): DirectoryLakeRecord[] {
  const useOf = ({ row }: DirectoryLakeRecord) => (row['object_id'] === '' ? null : JSON.stringify([row['script'], row['object_class'], row['object_id'], row['dimension']]));
  const last = new Map<string, DirectoryLakeRecord>();
  for (const r of day) {
    const use = useOf(r);
    const held = use === null ? undefined : last.get(use);
    if (use !== null && (!held || r.capturedMs > held.capturedMs || (r.capturedMs === held.capturedMs && r.seq > held.seq))) last.set(use, r);
  }
  return day.filter((r) => {
    const use = useOf(r);
    return use === null || last.get(use) === r;
  });
}

export class DirectoryLakeShortDayError extends Error {
  constructor(dataset: RollupDataset, day: string, expected: number, got: number) {
    super(`directory lake: ${dataset} holds ${got} rows for ${day} and the directory recorded ${expected}; the read is refused whole`);
    this.name = 'DirectoryLakeShortDayError';
  }
}

export function rollupReads(deps: DirectoryHistoryDeps, page = PAGE): RollupReads {
  const { admin } = deps;

  /** Whether `dataset`'s read from `since` reaches past its window, and how; null when the host answers alone. */
  const past = (dataset: RollupDataset, since: string | undefined): { lake: LakeQueryEngine; compare: boolean; cut: string } | null => {
    const mode = directoryLakeReadsFor(deps.mode, dataset);
    const cut = directoryLakeWindowStart(dataset, deps.nowMs).slice(0, 10);
    return mode === 'off' || !deps.lake || (since !== undefined && since >= cut) ? null : { lake: deps.lake, compare: mode === 'compare', cut };
  };

  /** The rows of `days` the lake holds, in key order (day first), each judged by its day's last read. */
  async function* lakeRows(lake: LakeQueryEngine, dataset: RollupDataset, days: readonly LedgerDay[], envelope: Pick<DirectoryLakeFilter, 'tenantId' | 'scopeId' | 'kind'>): AsyncGenerator<Record<string, unknown>> {
    if (days.length === 0) return;
    const ledger = new Map(days.map((d) => [d.day, { ...d, from: Date.parse(d.readAt) - READ_SLACK_MS, got: 0 }]));
    const until = dayAfter(days[days.length - 1]!.day, 1);
    let cursor: string | undefined;
    // A cost day is held until its last row is read; the other data sets never change a row's key.
    let held: DirectoryLakeRecord[] = [];
    const settled = (): Record<string, unknown>[] => {
      const rows = withoutReattributed(held).map((r) => r.row);
      if (rows.length > 0) ledger.get(String(rows[0]!['day']))!.got += rows.length;
      held = [];
      return rows;
    };
    for (;;) {
      const { records, more } = await queryDirectoryLake(lake, dataset, {
        ...envelope, since: days[0]!.day, until, order: 'asc', limit: page, ...(cursor !== undefined ? { cursor } : {}),
      });
      for (const r of records) {
        const day = ledger.get(String(r.row['day']));
        if (!day || r.capturedMs < day.from) continue;
        if (dataset === 'cost_days') {
          if (held.length > 0 && held[0]!.row['day'] !== r.row['day']) yield* settled();
          held.push(r);
          continue;
        }
        day.got += 1;
        yield r.row;
      }
      if (!more || records.length === 0) break;
      cursor = records[records.length - 1]!.rowKey;
    }
    yield* settled();
    if (Object.keys(envelope).length > 0) return;
    for (const d of ledger.values()) if (d.rows !== null && d.rows !== d.got) throw new DirectoryLakeShortDayError(dataset, d.day, d.rows, d.got);
  }

  /** K-70: a staff read of the lake is a `HostAdmin` read under K-24, recorded once, also when it throws. */
  const recorded = async <T>(actor: PlatformActorId, dataset: RollupDataset, filter: DayFilter, compare: boolean, read: (count: () => void) => Promise<T>): Promise<T> => {
    const { limit: _l, ...params } = filter;
    let n = 0;
    try {
      return await read(() => void (n += 1));
    } finally {
      await admin.recordDelegatedRead(actor, {
        method: 'lakeDirectory',
        tenantId: (filter.tenantId ?? null) as Parameters<HostAdmin['recordDelegatedRead']>[1]['tenantId'],
        scopeId: (filter.scopeId ?? null) as Parameters<HostAdmin['recordDelegatedRead']>[1]['scopeId'],
        params: { dataset, ...(compare ? { compare: true } : {}), ...params },
        resultCount: n,
      });
    }
  };

  /** One list read across the window: the host's own `read`, with the days before the cut from the lake. */
  const list = async <E extends { day: string }, F extends DayFilter>(spec: {
    dataset: RollupDataset;
    actor: PlatformActorId;
    filter: F;
    limit: number;
    read: (filter: F) => Promise<E[]>;
    ledger: (window: { since?: string; until: string }) => Promise<LedgerDay[]>;
    envelope: Pick<DirectoryLakeFilter, 'tenantId' | 'scopeId' | 'kind'>;
    entryOf: (row: Record<string, unknown>) => E;
    keep?: (entry: E) => boolean;
    /** Resume after this key: `keyOf` names an entry's, and the lake's older rows at or before it are skipped. */
    after?: { key: CostDayKey; keyOf: (entry: E) => CostDayKey };
  }): Promise<E[]> => {
    const { dataset, actor, filter, limit } = spec;
    const over = past(dataset, filter.since);
    if (!over) return spec.read(filter);
    const { lake, compare, cut } = over;
    const older = async (max: number): Promise<E[]> => {
      // A resume point inside the directory's window has nothing older left to read.
      if (spec.after && spec.after.key[0] >= cut) return [];
      const days = await spec.ledger({ ...(filter.since !== undefined ? { since: filter.since } : {}), until: earlierDay(filter.until, dayAfter(cut, -1)) });
      return recorded(actor, dataset, filter, compare, async (count) => {
        const out: E[] = [];
        for await (const row of lakeRows(lake, dataset, days, spec.envelope)) {
          const entry = spec.entryOf(row);
          if (spec.keep && !spec.keep(entry)) continue;
          // Key order is day first, so the days before the resume point are skipped without a compare.
          if (spec.after && !costDayKeyAfter(spec.after.keyOf(entry), spec.after.key)) continue;
          count();
          if (out.push(entry) >= max) break;
        }
        return out;
      });
    };
    if (compare) {
      const answer = await spec.read(filter);
      const old = answer.filter((e) => e.day < cut);
      if (old.length > 0) {
        try {
          const held = await older(old.length);
          if (JSON.stringify(held) !== JSON.stringify(old)) deps.report?.({ compare: dataset, directory: old.length, lake: held.length, first: old[0]!.day });
        } catch (err) {
          deps.report?.({ compare: dataset, error: (err as Error).message });
        }
      }
      return answer;
    }
    const held = await older(limit);
    if (held.length >= limit || (filter.until !== undefined && filter.until < cut)) return held;
    return [...held, ...(await spec.read({ ...filter, since: cut, limit: limit - held.length }))];
  };

  const read = (days: readonly { day: string; readAt: string | null; rows: number | null }[]): LedgerDay[] =>
    days.flatMap((d) => (d.readAt === null ? [] : [{ day: d.day, readAt: d.readAt, rows: d.rows }]));
  const requestLedger = async (actor: PlatformActorId, w: { since?: string; until: string }) => read(await admin.listRequestRollupDays!(actor, w));
  const costLedger = async (actor: PlatformActorId, w: { since?: string; until: string }) => read(await admin.listCostRollupDays!(actor, w));

  const sumCostDays = async (actor: PlatformActorId, filter: CostDayTotalsFilter): Promise<CostDayTotals> => {
    const over = past('cost_days', filter.since);
    if (!over) return admin.sumCostDays!(actor, filter);
    const { lake, compare, cut } = over;
    const until = earlierDay(filter.until, dayAfter(cut, -1));
    const older = async (): Promise<CostDayTotals> => {
      const days = await costLedger(actor, { since: filter.since, until });
      return recorded(actor, 'cost_days', { ...filter, until }, compare, async (count) => {
        const totals = costDayTotaller();
        const scopes = new Map<string, CostScope>();
        // One tenant's days are few rows, read as one range; the platform's, a day at a time.
        const parts = filter.tenantId !== undefined ? [days] : days.map((d) => [d]);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(DAYS_IN_FLIGHT, parts.length) }, async () => {
          while (next < parts.length) {
            for await (const raw of lakeRows(lake, 'cost_days', parts[next++]!, filter.tenantId !== undefined ? { tenantId: filter.tenantId } : {})) {
              const row = raw as unknown as CostDayRow;
              costDayOfRow(row); // Parsed, as the directory's list parses what it stored.
              count();
              totals.add(row as Parameters<typeof totals.add>[0]);
              if (row.scope_id !== '') addScope(scopes, { scopeId: row.scope_id, vertical: row.vertical, kind: row.kind as CostScope['kind'] });
            }
          }
        }));
        return { totals: totals.done(), scopes: inOrder(scopes) };
      });
    };
    if (compare) {
      const answer = await admin.sumCostDays!(actor, filter);
      try {
        const [directory, held] = [await admin.sumCostDays!(actor, { ...filter, until }), await older()];
        if (JSON.stringify(directory) !== JSON.stringify(held)) {
          deps.report?.({ compare: 'cost_days', sum: true, directory: directory.totals.length, lake: held.totals.length, since: filter.since, until });
        }
      } catch (err) {
        deps.report?.({ compare: 'cost_days', sum: true, error: (err as Error).message });
      }
      return answer;
    }
    const held = await older();
    if (filter.until < cut) return held;
    const rest = await admin.sumCostDays!(actor, { ...filter, since: cut });
    const scopes = new Map(held.scopes.map((s) => [s.scopeId, s]));
    for (const s of rest.scopes) addScope(scopes, s);
    // Every group is one day's, so the two halves share none and the older days come first.
    return { totals: [...held.totals, ...rest.totals], scopes: inOrder(scopes) };
  };

  return {
    ...(admin.listRequestDays && admin.listRequestRollupDays
      ? {
          listRequestDays: (actor, filter = {}) =>
            list<RequestDay, typeof filter>({
              dataset: 'request_days', actor, filter,
              limit: Math.min(filter.limit ?? REQUEST_ROLLUP_LIMIT_DEFAULT, REQUEST_ROLLUP_LIMIT_MAX),
              read: (f) => admin.listRequestDays!(actor, f),
              ledger: (w) => requestLedger(actor, w),
              envelope: {
                ...(filter.tenantId !== undefined ? { tenantId: filter.tenantId } : {}),
                ...(filter.scopeId !== undefined ? { scopeId: filter.scopeId } : {}),
                ...(filter.vertical !== undefined ? { kind: filter.vertical } : {}),
              },
              entryOf: (row) => requestDayOfRow(row as unknown as RequestDayRow),
            }),
        }
      : {}),
    ...(admin.listCostDays && admin.listCostRollupDays
      ? {
          listCostDays: (actor, filter = {}) =>
            list<CostDay, typeof filter>({
              dataset: 'cost_days', actor, filter,
              limit: Math.min(filter.limit ?? COST_ROLLUP_LIMIT_DEFAULT, COST_ROLLUP_LIMIT_MAX),
              read: (f) => admin.listCostDays!(actor, f),
              ledger: (w) => costLedger(actor, w),
              envelope: {
                ...(filter.tenantId !== undefined ? { tenantId: filter.tenantId } : {}),
                ...(filter.scopeId !== undefined ? { scopeId: filter.scopeId } : {}),
              },
              // The envelope's `kind` is a cost row's dimension, so these two are judged on the row.
              ...(filter.after ? { after: { key: filter.after, keyOf: costDayKeyOf } } : {}),
              keep: (e) => (filter.vertical === undefined || e.vertical === filter.vertical) && (filter.attribution === undefined || e.attribution === filter.attribution),
              entryOf: (row) => costDayOfRow(row as unknown as CostDayRow),
            }),
        }
      : {}),
    ...(admin.sumCostDays && admin.listCostRollupDays ? { sumCostDays } : {}),
    ...(admin.listMeterDays && admin.listMeterDayTakes
      ? {
          listMeterDays: (actor, filter = {}) =>
            list<MeterDay, typeof filter>({
              dataset: 'meter_days', actor, filter,
              limit: Math.min(filter.limit ?? METER_DAYS_LIMIT_DEFAULT, METER_DAYS_LIMIT_MAX),
              read: (f) => admin.listMeterDays!(actor, f),
              ledger: async (w) => read((await admin.listMeterDayTakes!(actor, w)).map((d) => ({ day: d.day, readAt: d.takenAt, rows: d.tenants }))),
              envelope: filter.tenantId !== undefined ? { tenantId: filter.tenantId } : {},
              entryOf: (row) => meterDayOfRow(row as unknown as MeterDayRow),
            }),
        }
      : {}),
  };
}

/** The directory's `MAX(vertical), MAX(kind)` per scope, a row at a time. */
function addScope(scopes: Map<string, CostScope>, s: CostScope): void {
  const held = scopes.get(s.scopeId);
  if (!held) scopes.set(s.scopeId, { ...s });
  else {
    if (s.vertical !== null && (held.vertical === null || s.vertical > held.vertical)) held.vertical = s.vertical;
    if (s.kind > held.kind) held.kind = s.kind;
  }
}
const inOrder = (scopes: Map<string, CostScope>): CostScope[] => [...scopes.values()].sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
