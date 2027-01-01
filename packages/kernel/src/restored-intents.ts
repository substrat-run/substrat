import { PLATFORM_REQUEST_ENTITY_TYPE, platformOutcomeEvent, scopeId, tenantId, type PlatformOutcomeEvent, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { writeOutcomeEventIn, type OutcomeEventStamp } from './email-intent.js';
import { KERNEL_ACTOR } from './kernel-outbox.js';
import type { SwitchSql } from './system-switch.js';

/** What of an intent's row its settle wrote, the payload included: a settle clears the message a mail carried. */
const SETTLED_COLUMNS = ['payload', 'status', 'attempts', 'last_error', 'last_failure', 'result', 'settled_at', 'mail_due'] as const;

/** An intent a dump brings back as waiting, that the store being replaced has settled. */
export interface KeptIntentOutcome {
  id: string;
  /** Its values for `SETTLED_COLUMNS`. */
  settled: (string | number | null)[];
  /** The event that announced it, written again after the load. Null where the settle wrote none, or it is pruned. */
  announced: { event: PlatformOutcomeEvent; tenantId: TenantId; scopeId: ScopeId } | null;
}

/** The newest outcome event of intent `id`. It sits on the intent, or on the entity a mail names as `about`. */
function outcomeEventOf(sql: SwitchSql, id: string, payload: unknown): KeptIntentOutcome['announced'] {
  let about: { entityType?: unknown; entityId?: unknown } | null | undefined;
  try {
    about = (JSON.parse(String(payload)) as { about?: typeof about } | null)?.about;
  } catch {
    // A payload that is no JSON names no entity.
  }
  for (const [type, entity] of [[PLATFORM_REQUEST_ENTITY_TYPE, id], [about?.entityType, about?.entityId]]) {
    if (typeof type !== 'string' || typeof entity !== 'string') continue;
    const row = sql.all(
      `SELECT type, tenant_id, scope_id, payload FROM _substrat_outbox
        WHERE entity_type = ? AND entity_id = ? AND actor = ?
          AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.request') END = ?
        ORDER BY id DESC LIMIT 1`,
      type, entity, JSON.stringify(KERNEL_ACTOR), id,
    )[0];
    const event = row && platformOutcomeEvent.safeParse({ type: row.type, entity: { entityType: type, entityId: entity }, payload: JSON.parse(String(row.payload)) });
    if (row && event?.success) return { event: event.data, tenantId: tenantId.parse(row.tenant_id), scopeId: scopeId.parse(row.scope_id) };
  }
  return null;
}

/**
 * The outcomes a restore in place keeps. A backup taken while a platform intent waited brings it back as
 * waiting, and the platform would run it again: a second mail, a second call, an older setting put back over a
 * newer one. The store the load replaces knows which of them ran, so it is asked, for every kind alike.
 *
 * Read before the load drops anything, and written after its rows are in (`keepIntentOutcomes`), in the load's
 * own transaction. An intent that waits in both is left to run. One the store does not know runs as well: the
 * store was empty, or an older backup was loaded into it since.
 *
 * Only for a load into the store's own scope: a copy settles what it brings (`settleCopiedWork`).
 */
export function keptIntentOutcomes(sql: SwitchSql, dumped: { columns: readonly string[]; rows: Iterable<readonly unknown[]> } | undefined): KeptIntentOutcome[] {
  if (!dumped || sql.all(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_platform_requests'`).length === 0) return [];
  const [id, status, payload] = ['id', 'status', 'payload'].map((c) => dumped.columns.indexOf(c)) as [number, number, number];
  const kept: KeptIntentOutcome[] = [];
  for (const row of dumped.rows) {
    if (row[status] !== 'pending' || typeof row[id] !== 'string') continue;
    const held = sql.all(`SELECT ${SETTLED_COLUMNS.join(', ')} FROM _substrat_platform_requests WHERE id = ? AND status != 'pending'`, row[id])[0];
    if (held) kept.push({ id: row[id], settled: SETTLED_COLUMNS.map((c) => held[c] as string | number | null), announced: outcomeEventOf(sql, row[id], row[payload]) });
  }
  return kept;
}

/**
 * Write them over the rows the load brought, and announce each again: the load took the first event with the rest
 * of the outbox, and put the module's own rows back to before it. The event is a new one, with a new id, so a
 * consumer that took the first takes this one too, as the settle of a second run would have had it. Once per
 * restore: a second restore announces it a second time, to rows that are back to before it again. What a consumer
 * asks the platform for on it is asked for again each time, under a new id.
 */
export function keepIntentOutcomes(sql: SwitchSql, kept: readonly KeptIntentOutcome[], stamp: Omit<OutcomeEventStamp, 'tenantId' | 'scopeId'>): void {
  for (const { id, settled, announced } of kept) {
    sql.run(`UPDATE _substrat_platform_requests SET ${SETTLED_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...settled, id);
    if (announced) writeOutcomeEventIn(sql, announced.event, { ...stamp, tenantId: announced.tenantId, scopeId: announced.scopeId });
  }
}
