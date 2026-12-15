/**
 * A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7): the broker in shadow beside the drain, the
 * comparison of the two, and the switch that makes the broker the real path for a tenant.
 *
 * **Three modes, per tenant**, decided by the control plane (`DELIVERY_BROKER_SHADOW`,
 * `DELIVERY_BROKER_LIVE`) and told to each scope on the answer to its wake (`wake.broker`):
 *
 * - `off`: the scope hands nothing off. The drain is the only path, as before A1.
 * - `shadow`: the scope hands off, and the broker delivers every message to the recorder alone
 *   (`SHADOW_RECEIVER`). The recorder writes one row into the broker's own database and does
 *   nothing else: no consumer runs, no intent is executed, no call leaves. The drain stays the real
 *   path.
 * - `live`: as `shadow`, and each intent is also owed to the real receiver (`LIVE_RECEIVER`), which
 *   asks the platform's drain engine to run that scope's intents now and holds the delivery until
 *   the intent is settled. The control plane stops driving that tenant's young intents itself; the
 *   broker is the one that asks. An event is only recorded, unless the control plane gives its
 *   real receivers to the broker as well: the lake (`lake`, A6) and the relay to the tenant's other
 *   apps (`relay`, K-74). Each rides on live only, and each is told per scope on the wake answer.
 *
 * **Which receivers a message is owed is fixed when the broker accepts it**, from the mode the
 * scope handed it off under (`receiversFor`), and stored with the message (`handoff_mode`). That is
 * the whole of the shadow guarantee: a message handed off in shadow has no delivery row at the real
 * receiver, so no later pass, mode change or restart can send it there. A message handed off live
 * keeps its live delivery after a cut-back, and the live receiver is idempotent on the intent's own
 * state, so the drain taking it back and the broker finishing it never run it twice.
 *
 * **The recorder stores no content.** A record is the broker's own message row without its body —
 * its id, kind, scope, type and commit time — plus when the recorder got it. A subject's erasure has
 * nothing in it to redact (`broker-erasure.ts` reaches the bodies the broker holds, which this never
 * copies).
 *
 * **The comparison** pairs, per (tenant, app), what the recorder got with what the drain did, read
 * from each scope's own rows at comparison time (`witnessQueries`): an intent the drain settled
 * (`settled_at`), an event it shipped to the lake (`drained_at`). Nothing is written on the drain's
 * path to make that possible. The window starts at each scope's handoff start (the marks it was
 * seeded at when the mode went on, `ShadowRecorder.start`) and ends `graceMs` ago: a message
 * younger than that is in flight on one side or both, and is counted apart.
 *
 * **Two filters narrow it, for a controlled trial (#3684)**: one scope (`scopeId`), and a lower
 * bound on commit time (`since`), so a new batch's percentiles are not moved by what came before
 * it. Both are applied in the reads on both sides, before their limits, so a filtered page counts
 * only what the filter admits. The answer says which it applied (`filter`): a broker from before
 * the filters ignores them and says nothing, and a reader refuses that answer rather than show an
 * unfiltered comparison under a filtered label.
 */
import type { BrokerMessage, BrokerMessageKind, BrokerSql, DeliveryReceiver, HandoffMarks } from './delivery-broker.js';
import { DeliveryFailure } from './delivery-policy.js';
import { emittedHere } from './scope-copy.js';
import { LAKE_RECEIVER, LIVE_LAKE_MODE } from './broker-lake-receiver.js';

export type DeliveryMode = 'off' | 'shadow' | 'live';

export const DELIVERY_MODES: readonly DeliveryMode[] = ['off', 'shadow', 'live'];

export const isDeliveryMode = (v: unknown): v is DeliveryMode => typeof v === 'string' && (DELIVERY_MODES as readonly string[]).includes(v);

/** The recorder's subscription: every message handed off in shadow or live. */
export const SHADOW_RECEIVER = 'shadow';

/** The real receiver's subscription: intents handed off live. */
export const LIVE_RECEIVER = 'live';

/**
 * The env var a script sets to hand off whatever the control plane says, owing every receiver as
 * A1–A4 did: `always`. For a test worker or a self-hosted script with no control plane to ask. The
 * uploader never sets it.
 */
export const DELIVERY_HANDOFF_ENV = 'SUBSTRAT_DELIVERY_HANDOFF';

/** What a handoff says about the messages it carries (`DeliveryBroker.handOff`'s second argument). */
export interface HandOffOptions {
  /** The mode the scope handed them off under. Absent (a scope from before A5, a harness): every receiver. */
  mode?: 'shadow' | 'live';
  /**
   * A6 (#3472): the lake is this broker's for the scope's events (`DELIVERY_BROKER_LAKE`), so each
   * event is also owed the lake receiver (`LAKE_RECEIVER`). Only with `mode: 'live'`; ignored
   * otherwise, so an event handed off in shadow never reaches the lake through the broker.
   */
  lake?: boolean;
  /**
   * K-74 (the relay's sending half): the scope's events go to the app's relay as well
   * (`DELIVERY_BROKER_RELAY`), so each event is also owed `RELAY_SUBSCRIPTION`, which hands it to
   * every app of the tenant that imports its type. Only with `mode: 'live'`, like `lake`; ignored
   * otherwise. A broker given no relay has no such subscription, so the event is owed nothing more.
   */
  relay?: boolean;
  /**
   * The marks this scope began handing off after, when its mode last went on: the comparison's
   * window starts there (`ShadowRecorder.start`). Sent, with no messages if need be, until the broker
   * has acknowledged one handoff carrying it.
   */
  start?: { tenantId: string; scopeId: string; after: HandoffMarks };
}

/**
 * The subscription an adapter registers the relay under (`BrokerRelay.receiver`). Its deliveries
 * have the store's retries, pause and dead letter (A4) like any receiver's. Declared here, beside
 * the modes that owe it, and re-exported by `broker-relay.ts`.
 */
export const RELAY_SUBSCRIPTION = 'relay';

/**
 * K-74: the handoff modes a broker stores for a message handed off `live` with the relay on, without
 * and with the lake. A broker from before never sees them: only a scope on the same kernel, told by
 * a control plane that knows them, hands off with `relay`.
 */
export const LIVE_RELAY_MODE = 'live+relay';
export const LIVE_LAKE_RELAY_MODE = 'live+lake+relay';

/** Each live mode, and the receivers beyond the recorder its events are owed. */
const LIVE_EVENT_RECEIVERS: Readonly<Record<string, readonly string[]>> = {
  live: [],
  [LIVE_LAKE_MODE]: [LAKE_RECEIVER],
  [LIVE_RELAY_MODE]: [RELAY_SUBSCRIPTION],
  [LIVE_LAKE_RELAY_MODE]: [LAKE_RECEIVER, RELAY_SUBSCRIPTION],
};

/**
 * The receivers a message is owed, from the mode it was handed off under: `undefined` is every
 * receiver the store has (no mode: A1–A4's behaviour). Only names the store knows are owed.
 */
export function receiversFor(mode: string | null | undefined, kind: BrokerMessageKind): readonly string[] | undefined {
  if (mode === 'shadow') return [SHADOW_RECEIVER];
  // Live: an intent is owed the real receiver; an event the lake (A6) and the relay (K-74) where its
  // mode says so. Neither ever owes an intent: there is nothing to ship or relay.
  const extra = mode && Object.hasOwn(LIVE_EVENT_RECEIVERS, mode) ? LIVE_EVENT_RECEIVERS[mode] : undefined;
  if (extra) return kind === 'intent' ? [SHADOW_RECEIVER, LIVE_RECEIVER] : [SHADOW_RECEIVER, ...extra];
  // K-74's receiver's half: an event another app's broker relayed is owed its one import subscription.
  if (mode?.startsWith(RELAYED_MODE_PREFIX)) return [mode.slice(RELAYED_MODE_PREFIX.length)];
  return undefined;
}

/**
 * K-74's receiver's half: the mode a broker stores with an event another app's broker relayed here,
 * followed by the one subscription it is owed (`BrokerStore.acceptRelayed`). No scope hands off under
 * it, so no handoff can reach an import subscription, and a relayed event reaches no other receiver.
 */
export const RELAYED_MODE_PREFIX = 'relayed:';

/**
 * The mode a broker stores with a message, from what its handoff said: `live` with `lake` and/or
 * `relay` is the live mode naming them; anything else is the mode as handed off (A5), and null for
 * none. Shadow never owes the lake or the relay, whatever the handoff says.
 */
export function storedHandoffMode(options: HandOffOptions): string | null {
  if (options.mode !== 'live') return options.mode ?? null;
  const lake = options.lake === true;
  const relay = options.relay === true;
  return lake && relay ? LIVE_LAKE_RELAY_MODE : lake ? LIVE_LAKE_MODE : relay ? LIVE_RELAY_MODE : 'live';
}

/** How long a record is kept: the week the comparison is read over, and a day. */
export const SHADOW_RETENTION_MS = 8 * 24 * 60 * 60_000;

/** How young a message may be and still be in flight on either side: the drain's 15-minute pass, and the lake's 5. */
export const SHADOW_GRACE_MS = 20 * 60_000;

/** How many records one prune deletes; the rest go in the next. */
const SHADOW_PRUNE_BATCH = 500;

/** One message as the recorder got it. No body, by construction. */
export interface ShadowRecord {
  id: string;
  kind: BrokerMessageKind;
  tenantId: string;
  scopeId: string;
  type: string;
  committedAt: string;
  /** Epoch ms the broker accepted it, and the recorder got it. */
  receivedAt: number;
  recordedAt: number;
}

/** A scope the recorder has a window for. */
export interface ShadowScope {
  tenantId: string;
  scopeId: string;
  /** The marks its handoff started after, per kind. */
  start: HandoffMarks;
  /** Epoch ms the window began. */
  startedAt: number;
}

/**
 * The recorder (the `SHADOW_RECEIVER` subscription) and the windows its comparison reads, over the
 * broker's own database (`broker_shadow_records`, `broker_shadow_starts`; schema step 5).
 */
export class ShadowRecorder {
  private readonly retentionMs: number;

  constructor(
    private readonly sql: BrokerSql,
    opts: { retentionMs?: number } = {},
  ) {
    this.retentionMs = opts.retentionMs ?? SHADOW_RETENTION_MS;
  }

  /**
   * The receiver: one row, copied from the broker's message row without its body. It writes nothing
   * else anywhere and calls nothing: in shadow this is all a delivery does. Idempotent by id.
   */
  receiver(now: () => number): DeliveryReceiver {
    return {
      deliver: async (m: BrokerMessage) => {
        this.sql.run(
          `INSERT OR IGNORE INTO broker_shadow_records (message_id, kind, tenant_id, scope_id, type, committed_at, received_at, recorded_at)
           SELECT id, kind, tenant_id, scope_id, type, committed_at, received_at, ? FROM broker_messages WHERE id = ?`,
          now(),
          m.id,
        );
      },
    };
  }

  /** A scope's window starts after `marks`: a new start replaces the last, since the mode went on again. */
  start(tenantId: string, scopeId: string, marks: HandoffMarks, now: number): void {
    this.sql.transaction(() => {
      for (const kind of ['event', 'intent'] as const) {
        this.sql.run(
          `INSERT INTO broker_shadow_starts (tenant_id, scope_id, kind, start_after, started_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, scope_id, kind) DO UPDATE SET start_after = excluded.start_after, started_at = excluded.started_at`,
          tenantId,
          scopeId,
          kind,
          marks[kind] ?? '',
          now,
        );
      }
    });
  }

  /** The scopes with a window, in scope id order, after `cursor`. */
  scopes(limit: number, cursor?: string): ShadowScope[] {
    const rows = this.sql.all<{ tenant_id: string; scope_id: string; kind: BrokerMessageKind; start_after: string; started_at: number }>(
      `SELECT tenant_id, scope_id, kind, start_after, started_at FROM broker_shadow_starts
        WHERE scope_id IN (SELECT DISTINCT scope_id FROM broker_shadow_starts WHERE scope_id > ? ORDER BY scope_id LIMIT ?)
        ORDER BY scope_id, kind`,
      cursor ?? '',
      limit,
    );
    const byScope = new Map<string, ShadowScope>();
    for (const r of rows) {
      const s = byScope.get(r.scope_id) ?? { tenantId: r.tenant_id, scopeId: r.scope_id, start: {}, startedAt: r.started_at };
      if (r.start_after) s.start[r.kind] = r.start_after;
      s.startedAt = Math.max(s.startedAt, r.started_at);
      byScope.set(r.scope_id, s);
    }
    return [...byScope.values()];
  }

  /** One scope's window, or null when this broker holds none for it (#3684). */
  scope(scopeId: string): ShadowScope | null {
    const rows = this.sql.all<{ tenant_id: string; scope_id: string; kind: BrokerMessageKind; start_after: string; started_at: number }>(
      'SELECT tenant_id, scope_id, kind, start_after, started_at FROM broker_shadow_starts WHERE scope_id = ? ORDER BY kind',
      scopeId,
    );
    let out: ShadowScope | null = null;
    for (const r of rows) {
      out ??= { tenantId: r.tenant_id, scopeId: r.scope_id, start: {}, startedAt: r.started_at };
      if (r.start_after) out.start[r.kind] = r.start_after;
      out.startedAt = Math.max(out.startedAt, r.started_at);
    }
    return out;
  }

  /**
   * One scope's records inside its window: ids past its start, committed before `before` (and, #3684,
   * at or after `since`), at most `limit` per kind.
   */
  records(scope: ShadowScope, before: string, limit: number, since?: string): ShadowRecord[] {
    return (['event', 'intent'] as const).flatMap((kind) =>
      this.sql
        .all<{
          message_id: string; kind: BrokerMessageKind; tenant_id: string; scope_id: string; type: string;
          committed_at: string; received_at: number; recorded_at: number;
        }>(
          `SELECT message_id, kind, tenant_id, scope_id, type, committed_at, received_at, recorded_at
             FROM broker_shadow_records
            WHERE tenant_id = ? AND scope_id = ? AND kind = ? AND message_id > ? AND committed_at < ?${since === undefined ? '' : ' AND committed_at >= ?'}
            ORDER BY message_id LIMIT ?`,
          scope.tenantId,
          scope.scopeId,
          kind,
          scope.start[kind] ?? '',
          before,
          ...(since === undefined ? [] : [since]),
          limit,
        )
        .map((r) => ({
          id: r.message_id,
          kind: r.kind,
          tenantId: r.tenant_id,
          scopeId: r.scope_id,
          type: r.type,
          committedAt: r.committed_at,
          receivedAt: r.received_at,
          recordedAt: r.recorded_at,
        })),
    );
  }

  /** Drop records past their retention (K-70). Windows stay: one row per scope and kind. */
  prune(now: number): void {
    this.sql.run(
      `DELETE FROM broker_shadow_records WHERE message_id IN (
         SELECT message_id FROM broker_shadow_records WHERE recorded_at <= ? LIMIT ?)`,
      now - this.retentionMs,
      SHADOW_PRUNE_BATCH,
    );
  }

  /** Epoch ms the oldest record's retention runs out, or null when it holds none. */
  nextWakeAt(): number | null {
    const row = this.sql.all<{ oldest: number | null }>('SELECT MIN(recorded_at) AS oldest FROM broker_shadow_records')[0];
    return row?.oldest == null ? null : row.oldest + this.retentionMs;
  }
}

/** What the drain did with one message, as its scope's own rows say. */
export interface DeliveryWitness {
  id: string;
  kind: BrokerMessageKind;
  committedAt: string;
  /** When the drain delivered it (the intent's `settled_at`, the event's `drained_at`), or null while it has not. */
  deliveredAt: string | null;
}

/**
 * The scope's half of the comparison: its own messages past `after`, committed before `before` (and,
 * #3684, at or after `since`), with what the drain did with each. Two reads by primary key range,
 * both `emittedHere`, as the handoff's own reads are, so the two sides count the same rows.
 */
export function witnessQueries(
  after: HandoffMarks,
  before: string,
  limit: number,
  since?: string,
): { kind: BrokerMessageKind; sql: string; params: unknown[] }[] {
  const from = (column: string) => (since === undefined ? '' : ` AND ${column} >= ?`);
  const lower = since === undefined ? [] : [since];
  return [
    {
      kind: 'event',
      sql: `SELECT id, occurred_at AS committed_at, drained_at AS delivered_at FROM _substrat_outbox
             WHERE id > ? AND occurred_at < ?${from('occurred_at')} AND ${emittedHere()} ORDER BY id LIMIT ?`,
      params: [after.event ?? '', before, ...lower, limit],
    },
    {
      kind: 'intent',
      sql: `SELECT id, requested_at AS committed_at, CASE WHEN status = 'pending' THEN NULL ELSE settled_at END AS delivered_at
              FROM _substrat_platform_requests WHERE id > ? AND requested_at < ?${from('requested_at')} AND ${emittedHere()} ORDER BY id LIMIT ?`,
      params: [after.intent ?? '', before, ...lower, limit],
    },
  ];
}

/** A witness read's rows, as witnesses. */
export function witnessesOf(kind: BrokerMessageKind, rows: readonly Record<string, unknown>[]): DeliveryWitness[] {
  return rows.map((r) => ({
    id: String(r.id),
    kind,
    committedAt: String(r.committed_at),
    deliveredAt: r.delivered_at == null ? null : String(r.delivered_at),
  }));
}

/** Latency, in ms from commit: how many, the median, the 95th percentile and the worst. */
export interface LatencyStats {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

/** One kind's comparison. */
export interface KindComparison {
  /** Messages in the window on either side. */
  compared: number;
  /** The message that owns the latency sample when the window compared exactly one. */
  onlyMessageId?: string;
  /** Delivered by both. */
  both: number;
  /** Delivered by the drain, never recorded by the broker: a handoff that did not happen, or was lost. */
  drainOnly: number;
  /** Recorded by the broker, not delivered by the drain (yet): the drain is behind, or has no path for it here. */
  brokerOnly: number;
  /** Delivered by neither: pending on both sides. */
  neither: number;
  /** The first ids of each difference, for an operator to look up. */
  drainOnlyIds: string[];
  brokerOnlyIds: string[];
  latencyMs: { drain: LatencyStats | null; broker: LatencyStats | null };
}

/** How many ids of each difference a comparison names. */
export const COMPARISON_SAMPLE = 20;

const percentile = (sorted: readonly number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;

function stats(values: number[]): LatencyStats | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted[sorted.length - 1]! };
}

/**
 * Pair what the recorder got with what the drain did, for one kind. A record and a witness are the
 * same message by id. Latency is from the message's commit: to the drain's delivery, and to the
 * recorder's (which is the broker's whole path: handoff, store, pass).
 */
export function compareKind(records: readonly ShadowRecord[], witnesses: readonly DeliveryWitness[]): KindComparison {
  const recorded = new Map(records.map((r) => [r.id, r]));
  const witnessed = new Map(witnesses.map((w) => [w.id, w]));
  const ids = [...new Set([...recorded.keys(), ...witnessed.keys()])].sort();
  const out: KindComparison = {
    compared: ids.length,
    ...(ids.length === 1 ? { onlyMessageId: ids[0]! } : {}),
    both: 0,
    drainOnly: 0,
    brokerOnly: 0,
    neither: 0,
    drainOnlyIds: [],
    brokerOnlyIds: [],
    latencyMs: { drain: null, broker: null },
  };
  const drain: number[] = [];
  const broker: number[] = [];
  for (const id of ids) {
    const r = recorded.get(id);
    const w = witnessed.get(id);
    const drained = w?.deliveredAt != null;
    const committedMs = Date.parse(r?.committedAt ?? w!.committedAt);
    if (drained) drain.push(Math.max(0, Date.parse(w!.deliveredAt!) - committedMs));
    if (r) broker.push(Math.max(0, r.recordedAt - committedMs));
    if (r && drained) out.both++;
    else if (drained) {
      out.drainOnly++;
      if (out.drainOnlyIds.length < COMPARISON_SAMPLE) out.drainOnlyIds.push(id);
    } else if (r) {
      out.brokerOnly++;
      if (out.brokerOnlyIds.length < COMPARISON_SAMPLE) out.brokerOnlyIds.push(id);
    } else out.neither++;
  }
  out.latencyMs = { drain: stats(drain), broker: stats(broker) };
  return out;
}

/** A scope whose witness could not be read, so its messages are not in the comparison. */
export interface UnreadScope {
  scopeId: string;
  error: string;
}

/** The comparison for one (tenant, app), as staff read it. Ids, types and times only. */
export interface DeliveryComparison {
  tenantId: string;
  app: string;
  /** The environment whose broker was compared (#3639): absent for production's. */
  environment?: string;
  /** Epoch ms it was read, and the window's end as an instant: younger messages are in flight. */
  at: number;
  before: string;
  /** Scopes compared, and those whose witness could not be read. */
  scopes: number;
  unread: UnreadScope[];
  /** A scope or a kind held more than one read takes: the counts are a floor. */
  truncated: boolean;
  /** Where the next page of scopes starts, or null. */
  nextCursor: string | null;
  /**
   * #3684: the filters this comparison applied, present only when one was asked for. A reader that
   * asked for a filter refuses an answer that does not name it here: a broker from before the
   * filters ignores them and compares everything.
   */
  filter?: ComparisonFilter;
  event: KindComparison;
  intent: KindComparison;
}

/** #3684: what a comparison is narrowed to. `since` is an instant, as `toISOString` writes it. */
export interface ComparisonFilter {
  /** One scope of the broker's (tenant, app, environment): the others are not read. */
  scopeId?: string;
  /** The lower bound on a message's commit time, inclusive; the grace still bounds it above. */
  since?: string;
}

/**
 * A commit-time bound as the comparison compares it: the instant `toISOString` writes, which is
 * how every commit time it reads is stored, so a text comparison orders them. Null when `value` is
 * not an ISO 8601 date-time with a zone.
 */
export function comparisonSince(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** How many messages of each kind one scope contributes to one read. */
export const COMPARISON_PER_SCOPE = 1_000;

/** How many scopes one comparison read covers; `nextCursor` names the rest. */
export const COMPARISON_SCOPES = 50;

/**
 * One scope's witness, however the broker reaches its scope. `since` (#3684) is a lower bound on
 * commit time the read applies before its limit, as `witnessQueries` does.
 */
export type WitnessReader = (scope: ShadowScope, before: string, limit: number, since?: string) => Promise<DeliveryWitness[]>;

/**
 * The comparison, both adapters' brokers: each scope with a window, its records against its
 * witness. A scope whose witness throws is named in `unread`, never counted as all broker-only.
 *
 * #3684: `scopeId` compares that one scope alone (none when this broker holds no window for it), and
 * takes no `cursor`; `since` leaves out what was committed before it, on both sides, before either
 * side's limit. Both are named back in `filter`.
 */
export async function compareDeliveries(
  recorder: ShadowRecorder,
  witness: WitnessReader,
  ids: { tenantId: string; app: string; environment?: string },
  opts: { now: number; graceMs?: number; cursor?: string; scopes?: number; perScope?: number; scopeId?: string; since?: string },
): Promise<DeliveryComparison> {
  const before = new Date(opts.now - (opts.graceMs ?? SHADOW_GRACE_MS)).toISOString();
  const limit = opts.perScope ?? COMPARISON_PER_SCOPE;
  const pageSize = opts.scopes ?? COMPARISON_SCOPES;
  if (opts.scopeId !== undefined && opts.cursor !== undefined) throw new TypeError('a comparison of one scope takes no cursor');
  let since: string | undefined;
  if (opts.since !== undefined) {
    const at = comparisonSince(opts.since);
    if (at === null) throw new TypeError(`'${opts.since}' is not an ISO 8601 instant`);
    since = at;
  }
  const filter: ComparisonFilter | undefined =
    opts.scopeId !== undefined || since !== undefined
      ? { ...(opts.scopeId !== undefined ? { scopeId: opts.scopeId } : {}), ...(since !== undefined ? { since } : {}) }
      : undefined;
  let scopes: ShadowScope[];
  if (opts.scopeId !== undefined) {
    const one = recorder.scope(opts.scopeId);
    scopes = one ? [one] : [];
  } else scopes = recorder.scopes(pageSize + 1, opts.cursor);
  const page = scopes.slice(0, pageSize);
  const records: ShadowRecord[] = [];
  const witnesses: DeliveryWitness[] = [];
  const unread: UnreadScope[] = [];
  let truncated = false;
  for (const scope of page) {
    let seen: DeliveryWitness[];
    try {
      seen = await witness(scope, before, limit, since);
    } catch (err) {
      unread.push({ scopeId: scope.scopeId, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const mine = recorder.records(scope, before, limit, since);
    for (const kind of ['event', 'intent'] as const) {
      let w = seen.filter((x) => x.kind === kind);
      let r = mine.filter((x) => x.kind === kind);
      // A side that filled its read stops at its last id; past it, the other side's ids are unknown
      // to it rather than missing. Compare only up to the lower of the two stops.
      const through = [w.length >= limit ? w.at(-1)!.id : null, r.length >= limit ? r.at(-1)!.id : null]
        .filter((x): x is string => x !== null)
        .sort()[0];
      if (through !== undefined) {
        truncated = true;
        w = w.filter((x) => x.id <= through);
        r = r.filter((x) => x.id <= through);
      }
      // The reads applied `since` before their limits; a witness that answered anything older is
      // still never counted under a filter that excludes it.
      if (since !== undefined) w = w.filter((x) => x.committedAt >= since);
      witnesses.push(...w);
      records.push(...r);
    }
  }
  return {
    tenantId: ids.tenantId,
    app: ids.app,
    ...(ids.environment ? { environment: ids.environment } : {}),
    at: opts.now,
    before,
    scopes: page.length - unread.length,
    unread,
    truncated,
    nextCursor: scopes.length > pageSize ? page.at(-1)!.scopeId : null,
    ...(filter ? { filter } : {}),
    event: compareKind(records.filter((r) => r.kind === 'event'), witnesses.filter((w) => w.kind === 'event')),
    intent: compareKind(records.filter((r) => r.kind === 'intent'), witnesses.filter((w) => w.kind === 'intent')),
  };
}

/** Where an intent stands in its scope, as the live receiver asks it. */
export type IntentState = 'pending' | 'settled' | 'absent';

/** The reads `intentStateQuery` makes: one primary-key read. */
export const intentStateQuery = (id: string): { sql: string; params: unknown[] } => ({
  sql: 'SELECT status FROM _substrat_platform_requests WHERE id = ?',
  params: [id],
});

/** An intent's state from `intentStateQuery`'s rows. */
export const intentStateOf = (rows: readonly { status?: unknown }[]): IntentState =>
  rows.length === 0 ? 'absent' : rows[0]!.status === 'pending' ? 'pending' : 'settled';

/**
 * What the platform answered the live receiver's ask: it ran (or queued) the drain, it did and comes
 * back for what that drain leaves pending (`kept`), or the tenant is not live.
 */
export type DriveAnswer = 'driven' | 'kept' | 'not-live';

export interface LiveIntentReceiverDeps {
  /** The intent's state in its scope, now. */
  state(message: BrokerMessage): Promise<IntentState>;
  /** Ask the platform's drain engine to run this scope's intents. Throws when the ask did not land. */
  drive(message: BrokerMessage): Promise<DriveAnswer>;
  /** The waits between looks at the intent after asking; their sum is how long one attempt waits. */
  settleWaitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

/** The live receiver's default looks after an ask: half a second, then one, two and four. */
export const LIVE_SETTLE_WAITS_MS: readonly number[] = [500, 1_000, 2_000, 4_000];

/**
 * The real receiver (`LIVE_RECEIVER`): an intent is delivered once it is no longer pending in its
 * scope. The broker does not run the intent itself; the drain engine does, as it always has, so an
 * intent is executed by one engine whichever path asked, and the ask is idempotent on the intent's
 * own state. A settled or absent intent is delivered at once (another driver took it). A pending
 * one is asked for and looked at again; still pending, the attempt fails and the broker retries it
 * under its policy. An event is never owed here (`receiversFor`), and is delivered as a no-op if one
 * ever is.
 *
 * `kept`: pending is no failure where the platform comes back for it. An intent can wait for hours (a
 * provider's `Retry-After`, a person who has not given consent), and counting that as failed attempts
 * paused this receiver for every other intent of the app, then gave up on one that was only waiting.
 *
 * `not-live`: the platform says this tenant is not live (a cut-back). The intent is the drain's
 * again, and the delivery settles here, so the broker never asks twice for what it no longer owns.
 */
export function liveIntentReceiver(deps: LiveIntentReceiverDeps): DeliveryReceiver {
  const waits = deps.settleWaitsMs ?? LIVE_SETTLE_WAITS_MS;
  const timers = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => void timers.setTimeout(r, ms)));
  return {
    deliver: async (m) => {
      if (m.kind !== 'intent') return;
      if ((await deps.state(m)) !== 'pending') return;
      const answer = await deps.drive(m);
      if (answer === 'not-live') return;
      for (const ms of waits) {
        await sleep(ms);
        if ((await deps.state(m)) !== 'pending') return;
      }
      if (answer === 'kept') return;
      throw new DeliveryFailure(`intent ${m.id} is still pending after the drain was asked to run it`, { status: 503 });
    },
  };
}
