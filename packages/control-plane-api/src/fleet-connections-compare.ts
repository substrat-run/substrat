/**
 * K-68 step 3f, part B3: the fleet's connection list (`GET /connections/health` naming no tenant) under
 * `DIRECTORY_CONNECTION_LIST=compare`. The directory's copy answers the request, as with the switch off.
 * After the answer, off the request, the list the tenant objects sent to the lake is read and compared
 * with what the copy answered, and one line says how they differ.
 *
 * Bounded per isolate, because one lake read walks every tenant's connections (up to
 * `FLEET_CONNECTIONS_LAKE_PAGES` queries): at most one comparison runs at a time, at most one starts per
 * `intervalMs`, and each is given `timeoutMs`. An offer past the bound is skipped and counted, and the
 * next line carries the count. The plane builds its API per request, so the worker holds one comparer
 * per isolate (`fleetConnectionsComparer()`) and hands it in, as it does `wireCountsCache()`.
 *
 * A line names counts, field names and tenant ids, never a connection's id, label, account or error.
 * Each use moves `last_ok_at` and `last_error_at`, and the lake is up to an interval behind, so those two
 * are not compared, and a connection the copy made within `FEED_LAG_MS` is counted as `recent`, not missing.
 */
import type { ConnectionHealthEntry } from '@substrat-run/contracts';
import type { FleetConnectionsLakeRead } from './directory-lake-reads.js';

/** The production bound: one comparison at a time, one started a minute, each given 20 s (inside `waitUntil`'s 30). */
export const FLEET_CONNECTIONS_COMPARE_DEFAULTS = { timeoutMs: 20_000, intervalMs: 60_000 } as const;
/** How far behind its object a connection's row in the lake may be: the send's four minutes, and one more. */
export const FEED_LAG_MS = 5 * 60_000;
/** Tenant ids one line names at most. */
const TENANTS_NAMED = 10;

/** The fields compared, by the name a line gives them. */
const FIELDS = ['tenant', 'vertical', 'provider', 'status', 'expiresAt', 'createdAt'] as const;
type Field = (typeof FIELDS)[number];

export interface FleetConnectionsDiff {
  copy: number;
  lake: number;
  /** In the copy, not in the lake, made before the feed's lag. */
  missingFromLake: number;
  /** In the copy, not in the lake, made within the feed's lag. Expected. */
  recent: number;
  /** In the lake, not in the copy (revoked or removed in the copy, or never there). */
  onlyInLake: number;
  /** Connections in both whose field differs, by field. `tenant` is the one that would list a connection under another team. */
  differs: Partial<Record<Field, number>>;
  /** Up to ten tenant ids (the copy's, else the lake's) of the connections that differ, sorted. */
  tenants: string[];
}

/** The difference between the copy's list and the lake's, as counts. Pure. */
export function diffFleetConnections(
  copy: readonly ConnectionHealthEntry[],
  lake: FleetConnectionsLakeRead['connections'],
  nowMs: number,
): FleetConnectionsDiff {
  const lakeById = new Map(lake.map((r) => [r.id, r]));
  const copyIds = new Set(copy.map((e) => e.id));
  const differs: Partial<Record<Field, number>> = {};
  const tenants = new Set<string>();
  let missingFromLake = 0;
  let recent = 0;
  for (const e of copy) {
    const r = lakeById.get(e.id);
    if (!r) {
      if (nowMs - Date.parse(e.createdAt) < FEED_LAG_MS) recent += 1;
      else (missingFromLake += 1, tenants.add(e.tenantId));
      continue;
    }
    const pairs: Record<Field, [unknown, unknown]> = {
      tenant: [e.tenantId, r.tenant_id],
      vertical: [e.vertical, r.vertical],
      provider: [e.provider, r.provider],
      status: [e.status, r.status],
      expiresAt: [e.expiresAt, r.expires_at],
      createdAt: [e.createdAt, r.created_at],
    };
    let any = false;
    for (const f of FIELDS) {
      if (pairs[f][0] !== pairs[f][1]) (differs[f] = (differs[f] ?? 0) + 1, (any = true));
    }
    if (any) tenants.add(e.tenantId);
  }
  let onlyInLake = 0;
  for (const r of lake) if (!copyIds.has(r.id)) (onlyInLake += 1, tenants.add(r.tenant_id));
  return { copy: copy.length, lake: lake.length, missingFromLake, recent, onlyInLake, differs, tenants: [...tenants].sort().slice(0, TENANTS_NAMED) };
}

export interface FleetConnectionsComparer {
  /**
   * Offer one comparison of what the copy answered (already narrowed to `filter.provider`) with the
   * lake's list. Returns the comparison to keep alive past the response, or undefined where it was
   * skipped at the bound. `read` is undefined where no lake is bound; that is reported, once an interval.
   * Never rejects.
   */
  offer(
    copy: readonly ConnectionHealthEntry[],
    read: (() => Promise<FleetConnectionsLakeRead>) | undefined,
    filter: { provider?: string },
  ): Promise<void> | undefined;
}

/** One isolate's comparer. `report` writes a line; the worker's writes `console.warn` or `console.log`. */
export function fleetConnectionsComparer({
  timeoutMs = FLEET_CONNECTIONS_COMPARE_DEFAULTS.timeoutMs,
  intervalMs = FLEET_CONNECTIONS_COMPARE_DEFAULTS.intervalMs,
  now = Date.now,
  report = (line: Record<string, unknown>) => (line['level'] === 'warn' ? console.warn : console.log)(JSON.stringify(line)),
}: {
  timeoutMs?: number;
  intervalMs?: number;
  now?: () => number;
  report?: (line: Record<string, unknown>) => void;
} = {}): FleetConnectionsComparer {
  let running = false;
  let startedAt = Number.NEGATIVE_INFINITY;
  let skipped = 0;
  return {
    offer(copy, read, filter) {
      const at = now();
      if (running || at - startedAt < intervalMs) {
        skipped += 1;
        return undefined;
      }
      startedAt = at;
      const held = skipped;
      skipped = 0;
      if (!read) {
        report({ level: 'warn', event: 'fleet-connections.compare-unavailable', reason: 'no lake is bound; nothing was compared', skipped: held });
        return Promise.resolve();
      }
      running = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the lake did not answer within ${timeoutMs} ms`)), timeoutMs);
      });
      // The slot is given back at the earlier of the answer and the timeout. A read left running past its
      // timeout is not waited for, and the interval bounds how many such reads one isolate can start.
      return Promise.race([read(), timedOut])
        .then((lake) => {
          const rows = lake.connections.filter((r) => !filter.provider || r.provider === filter.provider);
          const diff = diffFleetConnections(copy, rows, now());
          const level = diff.missingFromLake || diff.onlyInLake || Object.keys(diff.differs).length ? 'warn' : 'info';
          report({
            level,
            event: level === 'warn' ? 'fleet-connections.compare-differs' : 'fleet-connections.compare-level',
            ...(filter.provider ? { provider: filter.provider } : {}),
            ...diff,
            asOf: lake.asOf,
            skipped: held,
          });
        })
        .catch((err: unknown) => {
          report({ level: 'warn', event: 'fleet-connections.compare-failed', error: err instanceof Error ? err.message : String(err), skipped: held });
        })
        .finally(() => {
          clearTimeout(timer);
          running = false;
        });
    },
  };
}
