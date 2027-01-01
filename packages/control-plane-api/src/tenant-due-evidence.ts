/**
 * K-69's safety net (#3540): `GET /tenant-due/evidence`, the staff read of what the tenant due index
 * kept for the reserve's retirement. The `*\/15` pass's handoff checks are the reserve; each records
 * what it rescued and whether the index held it, and the nudge records what it re-checked, one tally
 * per UTC day and source, with the tenants each named. The index keeps 90 days.
 *
 * The control plane reads it from its index object (adapter-cloudflare's `tenant-due-evidence.ts`);
 * this package only names the shape, so a host with no index leaves the option unset and the route
 * answers 501. Nothing here is a decision: retiring the reserve is a person's, read off this.
 */

/** The most UTC days one read covers: the index keeps no more. */
export const TENANT_DUE_EVIDENCE_MAX_DAYS = 90;

export interface TenantDueEvidenceQuery {
  /** First UTC day, `YYYY-MM-DD`. */
  since: string;
  /** Last UTC day, inclusive. */
  until: string;
}

export interface TenantDueEvidenceReading {
  since: string;
  until: string;
  /** One entry per (day, source) that recorded anything: a handoff site, `nudge`, or `intent-drain-net-day`, what the intent drain's net used of its daily limits. */
  days: { day: string; source: string; counts: Record<string, number> }[];
  /** Each source's counts summed over the range. */
  totals: Record<string, Record<string, number>>;
  /** The coverage verdicts summed over every handoff site: `rescued`, then `covered`, `late`, `missed`, `unread`. */
  reserve: Record<string, number>;
  /** The tenants a handoff site rescued and the index did not cover, and those the nudge could not re-check. */
  named: {
    day: string;
    source: string;
    tenantId: string;
    verdict: string;
    dueAt: number | null;
    indexedAt: number | null | string;
    firstAt: number;
    lastAt: number;
    times: number;
  }[];
  namedTruncated: boolean;
}

/** Reads the evidence for a range of UTC days. */
export type TenantDueEvidenceReader = (query: TenantDueEvidenceQuery) => Promise<TenantDueEvidenceReading>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/**
 * The range a request asks for, or why it cannot be read. Both default to today (UTC); `until`
 * alone reads that one day.
 */
export function tenantDueEvidenceRange(
  raw: { since?: string | undefined; until?: string | undefined },
  now: number,
): TenantDueEvidenceQuery | { refused: string } {
  const today = new Date(now).toISOString().slice(0, 10);
  const since = raw.since ?? raw.until ?? today;
  const until = raw.until ?? (raw.since && raw.since > today ? raw.since : today);
  for (const day of [since, until]) {
    const at = Date.parse(`${day}T00:00:00.000Z`);
    if (!DAY.test(day) || Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day) {
      return { refused: `\`${day}\` is not a UTC day (YYYY-MM-DD)` };
    }
  }
  if (since > until) return { refused: '`since` is after `until`' };
  if ((Date.parse(until) - Date.parse(since)) / DAY_MS >= TENANT_DUE_EVIDENCE_MAX_DAYS) {
    return { refused: `at most ${TENANT_DUE_EVIDENCE_MAX_DAYS} days a read` };
  }
  return { since, until };
}

/** The most tenants' due-work objects one read looks at. */
export const TENANT_DUE_OBJECTS_MAX = 25;

/**
 * What a tenant's due-work object holds, for the staff read beside the evidence: counts and times only.
 * `unread` where the object could not be read, never zero rows.
 */
export type TenantDueObjectReading =
  | {
      tenantId: string;
      read: 'read';
      rows: number;
      pastDue: number;
      oldestDueAt: number | null;
      byKind: Record<string, { rows: number; pastDue: number; oldestDueAt: number }>;
      /** The stored alarm, null when none; it may lie in the past. */
      alarmAt: number | null;
      readAt: number;
    }
  | { tenantId: string; read: 'unread'; reason: string };

/** Reads those tenants' due-work objects as they stand. A plain read: no alarm and no row is set, moved, deleted or run. */
export type TenantDueObjectsReader = (tenantIds: readonly string[]) => Promise<TenantDueObjectReading[]>;

/** The tenants a request names (repeated `tenant`, or comma-separated), or why it cannot be read. */
export function tenantDueObjectsOf(raw: readonly string[], parse: (id: string) => string): string[] | { refused: string } {
  const named = [...new Set(raw.flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== ''))];
  if (named.length > TENANT_DUE_OBJECTS_MAX) return { refused: `at most ${TENANT_DUE_OBJECTS_MAX} tenants a read` };
  try {
    return named.map(parse);
  } catch {
    return { refused: '`tenant` is not a tenant id' };
  }
}

/**
 * What the directory object (the one that holds the registry and arms its own alarm) has stored and waits to run for,
 * for the same staff read: counts and times only. A kind whose due time the directory does not keep says
 * `no due time kept`, never zero; `unread` where the object could not be read.
 */
export type DirectoryArmedWorkReading =
  | {
      read: 'read';
      /** The stored alarm, null when none; it may lie in the past. */
      alarmAt: number | null;
      readAt: number;
      /** When the object that answered started: close to `readAt` means its start may have just re-armed the alarm. */
      startedAt: number;
      kinds: Record<string, { waiting: boolean; count: number | 'not counted'; dueAt: number | 'no due time kept'; pastDue: boolean | 'no due time kept' }>;
    }
  | { read: 'unread'; reason: string };

/** Reads the directory object as it stands. A plain read: no alarm is set, moved or deleted and no pass runs. */
export type DirectoryArmedWorkReader = () => Promise<DirectoryArmedWorkReading>;
