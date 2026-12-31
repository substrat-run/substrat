/**
 * Broker to broker, and request-reply (K-74, rfc/broker-and-tenant-isolation.md §4.3–§4.4, #3469).
 *
 * A delivery broker (`delivery-broker.ts`) owns what its app's scopes handed off. This is how it
 * hands a message to ANOTHER app of the tenant: through the router, to the receiving app's broker,
 * which delivers to its own scope. Every hop acknowledges and drops a duplicate by message id:
 *
 *   scope → broker            `BrokerStore.accept`, by id (A1)
 *   broker → router → broker  the sender keeps one row per (message, receiving app), so a retried
 *                             message goes again only where it was not accepted; the receiver keeps
 *                             one row per (calling app, message), so a repeat is acknowledged and
 *                             nothing is stored twice
 *   broker → scope            the receiving broker keeps whether it delivered, and the scope's
 *                             import door journals by event id besides (#1705)
 *
 * **The receiver's half (K-74).** The receiving broker applies the policy its own app declares on
 * `events.consumes[].delivery`. An event it accepts is handed, in the same write, to its own store
 * (`BrokerStore.acceptRelayed`) under a subscription per (from app, type) (`importSubscription`), so
 * that app's attempts, backoff, ordered lanes, pause and dead letter are the store's as for any
 * receiver, and its dead letters are resent, discarded and erased where every other one is. Which
 * imports the version declares is fixed per deployed version (`imports`); a relayed event no import
 * declares goes under the platform's policy in one subscription (`IMPORT_SUBSCRIPTION`), which also
 * takes over what a version that dropped an import left open (`adopts`). The hop to the router stays
 * on the relay subscription's policy: transport is the platform's, consumption the receiver's. A
 * request is still delivered from the inbox, on the relay's own schedule.
 *
 * The router stores nothing. It names the caller from what it verified (K-66's three lines), and
 * resolves the receiving instance by the peer call's rule.
 *
 * **What crosses is decided at each end by that end's own running code, as #1705 decides it.** An
 * event leaves only through the producer scope's export read (`RelayExports.exportOne`), so the
 * same `exports` declaration, `readPermission`, classification, version and cascade rules that
 * decide a pulled batch decide a pushed message, and a withheld row is named without its payload.
 * The receiving scope's import door then admits the producer as a peer, as it does today. The
 * broker carries what those doors released and parses only the envelope.
 *
 * **Request-reply.** The sending broker records who waits (the scope, and a resume target) and a
 * deadline. A reply is paired with its request on arrival, judged against the deadline by the
 * clock at that moment, not by whether an expiry pass has run: a reply at or after the deadline is
 * refused and logged, never applied (K-62). Expiry and pairing each move a wait out of `waiting`
 * with one conditional write, so exactly one of them wins a race, and the resume target is handed
 * one outcome, once. The resume target is generic: a K-62 attempt's record operation today, a
 * kernel process (Track C) later.
 *
 * Everything here is synchronous over the broker's own SQLite (`BrokerSql`) except the four seams,
 * which an adapter provides. Nothing runs unless an adapter is given a relay, which no deployment
 * is yet: the broker's switch is the binding (#3483), and the relay is a further option on it.
 */
import {
  RELAY_KEY_MAX,
  type ExportedEvent,
  type OfferedMember,
  type RelayAnswer,
  type BrokerRelayCaller,
  type RelayEnvelope,
  type RelayHandoff,
  type RelayMessage,
  type RelayRefusal,
  type ReceiverDelivery,
  type WithheldEvent,
  scopeMovingOf,
} from '@substrat-run/contracts';
import { screenRelayBody, screenRelayError } from './broker-relay-erasure.js';
import { RELAY_SUBSCRIPTION } from './broker-modes.js';
import { migrateBrokerStore } from './broker-schema.js';
import {
  BROKER_DELIVERED_RETENTION_MS,
  retryAfter,
  type BrokerMessage,
  type BrokerSql,
  type BrokerStore,
  type BrokerSubscriptionSpec,
  type DeliveryReceiver,
} from './delivery-broker.js';
import { DeliveryFailure, type DeliveryPolicyInput } from './delivery-policy.js';

// -- the seams ---------------------------------------------------------------------------------

/** An app that subscribes, and every type it imports from the calling app, where the answer says. */
export interface RelaySubscription {
  app: string;
  types?: readonly string[];
  /** D-89: the types it takes as a member of a contract it is bound to the calling app for. */
  offered?: readonly OfferedMember[];
}

/**
 * The router, as a sending broker reaches it. Who is calling is the transport's to name, from the
 * dispatch it runs under, never an argument: neither method takes the calling app.
 */
export interface RelayRouter {
  /**
   * The apps of the tenant that subscribe to `type` from the calling app, from the installation.
   * `scopeId` is the scope whose message is being resolved, which the relay always names: a transport
   * that cannot name the calling scope from its dispatch (the supervisor's, #3491) sends it, and the
   * router holds it to its directory. Absent only where no message is in hand (the pure host's
   * eligibility read); a transport that needs it refuses such a call.
   */
  subscribers(input: { tenantId: string; scopeId?: string; type: string }): Promise<readonly RelaySubscription[]>;
  /** Carry one message to one app's broker. A throw is a failure, retried; an answer is final. */
  forward(tenantId: string, handoff: RelayHandoff): Promise<RelayAnswer>;
}

/** The producer scope's own export read, for one event and one consumer (#1705's rules, unchanged). */
export type ExportOutcome =
  | { outcome: 'released'; event: ExportedEvent }
  | { outcome: 'withheld'; withheld: WithheldEvent }
  /** The producer does not export the type: it is never relayed, and this is final. */
  | { outcome: 'unexported' }
  /** The consumer lacks a key it needs here. Authority can change, so this is retried, never final. */
  | { outcome: 'paused'; missing: readonly string[] };

export interface RelayExports {
  exportOne(input: {
    tenantId: string;
    scopeId: string;
    consumer: string;
    message: BrokerMessage;
    /** Every type the consumer imports from this app (`ExportReadInput.due`). Absent: not known. */
    due?: readonly string[];
    /** D-89: the types it takes as a contract's member (`ExportReadInput.offered`). Absent: none. */
    offered?: readonly OfferedMember[];
  }): Promise<ExportOutcome>;
}

/**
 * The receiving broker's delivery to its own scope. A throw is a failure: an event's is its import
 * subscription's to retry or dead-letter (`DeliveryFailure`'s `permanent`, `status` and
 * `retryAfterMs` are read as for any receiver), a request's is retried on the relay's schedule.
 */
export interface RelayLocal {
  deliver(envelope: RelayEnvelope): Promise<void>;
}

/**
 * Where a request's outcome is handed: a K-62 attempt's record operation, in the waiting scope,
 * run as the system of `module` (whose `system:<module>` grants decide what it may do, #3492).
 */
export interface ResumeTarget {
  module: string;
  operation: string;
  attemptId: string;
}

export type ResumeResult =
  | { outcome: 'answered'; reply: { id: string; type: string; body: unknown; from: BrokerRelayCaller } }
  /** The deadline passed, or the request could not be carried. The attempt is abandoned (K-62). */
  | { outcome: 'expired'; reason: 'deadline' | 'no-broker' | 'refused' };

export interface RelayResume {
  /** A throw is a failure, retried: the outcome is decided already and only its handing over repeats. */
  resume(input: { tenantId: string; scopeId: string; requestId: string; target: ResumeTarget; result: ResumeResult }): Promise<void>;
}

/** The runtime's console, which the kernel's lib does not declare (as `async-invocation-log.ts`). */
declare const console: { log(message: string): void };

// -- constants ---------------------------------------------------------------------------------

/** The subscription an adapter registers the relay under: declared beside the modes that owe it. */
export { RELAY_SUBSCRIPTION };

/**
 * K-74's receiver's half: the subscription a relayed event no declared import names is owed under,
 * with the platform's policy (or the broker's `importPolicy`). It also adopts the open deliveries of
 * an import the running version no longer declares (`BrokerSubscriptionSpec.adopts`).
 */
export const IMPORT_SUBSCRIPTION = 'import';

/** The subscription a relayed event of `type` from app `from` is owed under, where the version declares that import. */
export const importSubscription = (from: string, type: string): string => `${IMPORT_SUBSCRIPTION}:${from}:${type}`;

/** One import a deployed version declares: the edge, and the receiver policy it declares, if any (contracts' `relayImport`). */
export interface RelayImport {
  from: string;
  type: string;
  delivery?: ReceiverDelivery;
}

/**
 * The store subscriptions a receiving broker registers for `imports` (K-74's receiver's half): one per
 * declared (from, type), under its declared policy over `base`, and the undeclared one
 * (`IMPORT_SUBSCRIPTION`) under `base`. Each is `explicit`, so only a relayed event is ever owed to it,
 * and per (tenant, key) in its lanes, as a pure host's broker may carry several tenants. `base` is the
 * platform's policy unless a test shortens it. An adapter registers each under `BrokerRelay.importReceiver`.
 */
export function importSubscriptionsOf(imports: readonly RelayImport[], base: DeliveryPolicyInput = {}): BrokerSubscriptionSpec[] {
  const declared = new Map<string, RelayImport>();
  for (const i of imports) {
    const name = importSubscription(i.from, i.type);
    if (declared.has(name)) throw new Error(`relay: '${i.from}' '${i.type}' is imported twice — one import is one subscription under one policy`);
    declared.set(name, i);
  }
  const over = (d: ReceiverDelivery | undefined): DeliveryPolicyInput =>
    d ? { ...base, ...d, ...(base.backoff || d.backoff ? { backoff: { ...base.backoff, ...d.backoff } } : {}) } : base;
  return [
    ...[...declared].map(([name, i]) => ({ name, policy: over(i.delivery), explicit: true, tenantLanes: true })),
    { name: IMPORT_SUBSCRIPTION, policy: base, explicit: true, tenantLanes: true, adopts: `${IMPORT_SUBSCRIPTION}:` },
  ];
}

/**
 * The id a relayed event is kept under in the receiving store: the calling app's name before the
 * event's own id, so one app cannot take another's id in this store, and a lane, which is one
 * calling app's, still runs in id order.
 */
export const relayedMessageId = (callerApp: string, id: string): string => `${callerApp}:${id}`;

/** The waits after each failure of a relay row of its own: a request or reply sent, a delivery to the scope, a resume. */
export const RELAY_RETRY_MS: readonly number[] = [1_000, 5_000, 30_000, 2 * 60_000, 10 * 60_000];

/** The longest a request may wait. A deadline past it is refused at `request`. */
export const BROKER_WAIT_MAX_MS = 24 * 60 * 60_000;

/** How many items of each kind one relay pass attempts before it yields. */
export const RELAY_PASS_BATCH = 50;

/** How long an event waits for a scope a move holds still (`scope_moving`): a move changes its route within seconds. */
export const SCOPE_MOVING_WAIT_MS = 5_000;

/**
 * How long a settled relay row is kept: the window a repeated hop is recognised in. Past it a
 * repeat is stored again, and the scope's door is what still drops it (#1705's journal).
 */
export const RELAY_RETENTION_MS = BROKER_DELIVERED_RETENTION_MS;

// -- storage -----------------------------------------------------------------------------------

/**
 * The relay's own tables are step 4 of `BROKER_SCHEMA` (broker-schema.ts), beside the store's and
 * touching none of them. What each holds is written there.
 */


export type HopState = 'owed' | 'accepted' | 'no-broker' | 'refused' | 'unexported';

export interface RelayHop {
  app: string;
  state: HopState;
  attempts: number;
  lastError: string | null;
}

export interface WaitRecord {
  requestId: string;
  tenantId: string;
  scopeId: string;
  toApp: string;
  target: ResumeTarget;
  deadline: number;
  state: 'waiting' | 'answered' | 'expired';
  reason: string | null;
  replyId: string | null;
  resumedAt: number | null;
}

/** What a scope's host code asks its broker to send and wait for. */
export interface RelayRequest {
  id: string;
  tenantId: string;
  scopeId: string;
  to: string;
  type: string;
  body: unknown;
  /** Epoch ms the requester stops waiting. */
  deadline: number;
  resume: ResumeTarget;
}

/** What the receiving app's host code sends back. */
export interface RelayReply {
  id: string;
  tenantId: string;
  scopeId: string;
  /** The requesting app, as the request's envelope named it (`caller.app`). */
  to: string;
  requestId: string;
  type: string;
  body: unknown;
}

/** One relay pass's outcome. */
export interface RelayPass {
  sent: number;
  delivered: number;
  expired: number;
  resumed: number;
  failed: number;
  nextAt: number | null;
}

export interface BrokerRelayOptions {
  router: RelayRouter;
  exports: RelayExports;
  local: RelayLocal;
  resume: RelayResume;
  /**
   * K-74's receiver's half: this broker's own store, which takes each accepted event under its import
   * subscription (`acceptRelayed`). A function, because the store is built after the relay: its
   * subscriptions include the relay's receivers. The adapter supplies it.
   */
  store: () => Pick<BrokerStore, 'acceptRelayed'>;
  /**
   * The imports this deployed version declares, each with its receiver policy: fixed per version
   * (contracts' `RELAY_IMPORTS_BINDING` on a hosted script). Omitted: every relayed event goes under
   * `IMPORT_SUBSCRIPTION`. The adapter registers the matching subscriptions (`importSubscriptionsOf`).
   */
  imports?: readonly RelayImport[];
  now?: () => number;
  /** The waits after each failure of the relay's own rows. Defaults to `RELAY_RETRY_MS`. */
  retryMs?: readonly number[];
  /** The longest a request may wait. Defaults to `BROKER_WAIT_MAX_MS`. */
  maxWaitMs?: number;
  /** How long a settled row is kept. Defaults to `RELAY_RETENTION_MS`. */
  retentionMs?: number;
  /** One structured line per refusal and expiry. Defaults to a JSON console line. */
  log?: (line: Record<string, unknown>) => void;
}

const refused = (reason: RelayRefusal, message: string): RelayAnswer => ({ outcome: 'refused', reason, message });

/**
 * Each event whose every hop is settled, with when the last of them settled: the dedup window runs
 * from the final settlement, not from when the subscribers were resolved, so a hop that stayed owed
 * past the retention still keeps its window once it settles. An event with no subscribers has only
 * the resolution row, whose time is the fallback.
 */
/**
 * A settled hop (`h`) of an event with no hop still owed: what the prune and the wake read, each from
 * the settled hops' own index (`broker_relay_hops_settled`), never by grouping every hop kept.
 */
const SETTLED_HOP = `h.state != 'owed'
  AND NOT EXISTS (SELECT 1 FROM broker_relay_hops o WHERE o.message_id = h.message_id AND o.state = 'owed')`;

/** When the event of hop `h` settled: its last hop's. */
const EVENT_SETTLED_AT = '(SELECT MAX(x.updated_at) FROM broker_relay_hops x WHERE x.message_id = h.message_id)';

const REFUSAL_TEXT: Record<RelayRefusal, string> = {
  late: 'the reply arrived after its request’s deadline, and is refused (K-62)',
  'unknown-request': 'no request of this broker has that id',
  'wrong-app': 'the request did not go to the app that replied',
  'already-answered': 'the request was answered already, by another reply',
  forbidden: 'the router refused the call',
};

interface InboxRow {
  caller_app: string;
  id: string;
  kind: string;
  envelope_body: string;
  attempts: number;
}

interface OutgoingRow {
  id: string;
  kind: 'request' | 'reply';
  tenant_id: string;
  scope_id: string;
  to_app: string;
  type: string;
  body: string;
  committed_at: string;
  request_id: string | null;
  deadline: number | null;
  attempts: number;
}

interface WaitRow {
  request_id: string;
  tenant_id: string;
  scope_id: string;
  to_app: string;
  resume: string;
  deadline: number;
  state: WaitRecord['state'];
  reason: string | null;
  reply_id: string | null;
  reply_body: string | null;
  resume_attempts: number;
  resumed_at: number | null;
}

/**
 * One broker's relay: the sending half (`receiver`, `request`, `reply`), the receiving half
 * (`accept`), and the pass that drives both (`pass`). An adapter keeps one per broker.
 */
export class BrokerRelay {
  private readonly now: () => number;
  private readonly retryMs: readonly number[];
  private readonly log: (line: Record<string, unknown>) => void;

  constructor(
    private readonly sql: BrokerSql,
    private readonly opts: BrokerRelayOptions,
  ) {
    // The store's steps include the relay's tables (step 4); running them again is a no-op.
    migrateBrokerStore(sql);
    this.now = opts.now ?? Date.now;
    this.retryMs = opts.retryMs ?? RELAY_RETRY_MS;
    this.log = opts.log ?? ((line) => console.log(JSON.stringify({ broker: 'relay', ...line })));
    this.declared = new Set((opts.imports ?? []).map((i) => importSubscription(i.from, i.type)));
  }

  /** K-74: the import subscriptions this version declares. */
  private readonly declared: ReadonlySet<string>;

  /** The subscription a relayed event of `type` from `from` is owed under here. */
  private importReceiverOf(from: string, type: string): string {
    const name = importSubscription(from, type);
    return this.declared.has(name) ? name : IMPORT_SUBSCRIPTION;
  }

  /**
   * K-74's receiver's half: hand an accepted event to this broker's store, under its import
   * subscription. Inside the caller's transaction, so the receipt and the custody are one write.
   */
  private handOver(envelope: RelayEnvelope, now: number): void {
    const { caller, message } = envelope;
    this.opts.store().acceptRelayed(
      {
        id: relayedMessageId(caller.app, message.id),
        kind: 'event',
        tenantId: envelope.tenantId,
        // The receiving scope: the delivery is to it, and its counts and erasure are its own.
        scopeId: envelope.target.scopeId,
        type: message.type,
        body: JSON.stringify(envelope),
        committedAt: message.committedAt,
        ...(message.key !== undefined ? { key: message.key } : {}),
      },
      this.importReceiverOf(caller.app, message.type),
      now,
    );
  }

  /**
   * The receiver an adapter registers under every subscription `importSubscriptionsOf` returns: it
   * delivers the relayed event to the receiving scope. A failure keeps its class (`permanent`,
   * `status`, `retryAfterMs`), so the subscription's policy reads it as any receiver's, and its text is
   * screened against the scope's tombstones as the relay screens its own.
   */
  importReceiver(): DeliveryReceiver {
    return {
      deliver: async (message) => {
        const envelope = JSON.parse(message.body) as RelayEnvelope;
        try {
          await this.opts.local.deliver(envelope);
        } catch (err) {
          const e = (err ?? {}) as { message?: unknown; status?: unknown; retryAfterMs?: unknown; permanent?: unknown; name?: unknown };
          const text = screenRelayError(this.sql, envelope.tenantId, envelope.target.scopeId, err instanceof Error ? err.message : String(err));
          // A move holds the scope for seconds, and nothing of the event was applied: it waits, whether or not a repeat is safe.
          if (scopeMovingOf(err)) throw new DeliveryFailure(text, { waitMs: SCOPE_MOVING_WAIT_MS });
          throw new DeliveryFailure(text, {
            ...(typeof e.status === 'number' ? { status: e.status } : {}),
            ...(typeof e.retryAfterMs === 'number' ? { retryAfterMs: e.retryAfterMs } : {}),
            ...(e.permanent === true || e.name === 'ZodError' ? { permanent: true } : {}),
          });
        }
      },
    };
  }

  // -- the sending half: events --------------------------------------------------------------

  /**
   * The receiver an adapter registers as `RELAY_SUBSCRIPTION`: an event goes to every subscribing
   * app, and an intent is nothing to relay. A throw is the store's to retry (A4's policy), and the
   * retry carries the event again only to an app that did not accept it.
   */
  receiver(): DeliveryReceiver {
    return {
      deliver: async (message) => {
        if (message.kind === 'event') await this.relayEvent(message);
      },
    };
  }

  private async relayEvent(message: BrokerMessage): Promise<void> {
    const subscriptions = () => this.opts.router.subscribers({ tenantId: message.tenantId, scopeId: message.scopeId, type: message.type });
    let asked: readonly RelaySubscription[] | undefined;
    if (!this.resolved(message.id)) {
      asked = await subscriptions();
      const apps = asked.map((s) => s.app);
      const at = this.now();
      this.sql.transaction(() => {
        this.sql.run(
          `INSERT OR IGNORE INTO broker_relay_hops (message_id, app, state, updated_at) VALUES (?, '', 'resolved', ?)`,
          message.id,
          at,
        );
        for (const app of new Set(apps)) {
          this.sql.run(
            `INSERT OR IGNORE INTO broker_relay_hops (message_id, app, state, updated_at) VALUES (?, ?, 'owed', ?)`,
            message.id,
            app,
            at,
          );
        }
      });
    }
    const failures: string[] = [];
    for (const hop of this.hops(message.id).filter((h) => h.state === 'owed')) {
      try {
        // A retry owes the hops it resolved, and asks again only for what each app imports now.
        asked ??= await subscriptions();
        const subscription = asked.find((s) => s.app === hop.app);
        const due = subscription?.types;
        const offered = subscription?.offered;
        const exported = await this.opts.exports.exportOne({
          tenantId: message.tenantId,
          scopeId: message.scopeId,
          consumer: hop.app,
          message,
          ...(due ? { due } : {}),
          ...(offered && offered.length > 0 ? { offered } : {}),
        });
        if (exported.outcome === 'unexported') {
          this.settleHop(message.id, hop.app, 'unexported');
          continue;
        }
        if (exported.outcome === 'paused') throw new Error(`paused: '${hop.app}' lacks ${exported.missing.join(', ')}`);
        const body = exported.outcome === 'released' ? { event: exported.event } : { withheld: exported.withheld };
        // The ordering key, only with a released event: a key can be read from the payload, which a
        // withheld one keeps back. One too long to carry goes unordered rather than refused.
        const key = exported.outcome === 'released' && message.key !== undefined && message.key.length <= RELAY_KEY_MAX ? message.key : undefined;
        const answer = await this.opts.router.forward(message.tenantId, {
          to: hop.app,
          message: {
            id: message.id,
            kind: 'event',
            scopeId: message.scopeId as RelayMessage['scopeId'],
            type: message.type,
            body,
            committedAt: message.committedAt,
            ...(key !== undefined ? { key } : {}),
          },
        });
        this.settleHop(message.id, hop.app, answer.outcome === 'refused' ? 'refused' : answer.outcome, answer.outcome === 'refused' ? answer.reason : null);
      } catch (err) {
        // Screened against the scope's tombstones as it is stored: an erasure that landed while the
        // call was out must not come back through the text of its failure.
        const error = screenRelayError(this.sql, message.tenantId, message.scopeId, err instanceof Error ? err.message : String(err));
        this.sql.run(
          'UPDATE broker_relay_hops SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE message_id = ? AND app = ?',
          error.slice(0, 500),
          this.now(),
          message.id,
          hop.app,
        );
        failures.push(`${hop.app}: ${error}`);
      }
    }
    if (failures.length > 0) throw new Error(`relay: ${failures.join('; ')}`.slice(0, 500));
  }

  private resolved(messageId: string): boolean {
    return this.sql.all("SELECT 1 FROM broker_relay_hops WHERE message_id = ? AND app = ''", messageId).length > 0;
  }

  private settleHop(messageId: string, app: string, state: HopState, error: string | null = null): void {
    this.sql.run(
      'UPDATE broker_relay_hops SET state = ?, last_error = ?, updated_at = ? WHERE message_id = ? AND app = ?',
      state,
      error,
      this.now(),
      messageId,
      app,
    );
  }

  /** The per-app state of one relayed event. */
  hops(messageId: string): RelayHop[] {
    return this.sql
      .all<{ app: string; state: HopState; attempts: number; last_error: string | null }>(
        "SELECT app, state, attempts, last_error FROM broker_relay_hops WHERE message_id = ? AND app <> '' ORDER BY app",
        messageId,
      )
      .map((r) => ({ app: r.app, state: r.state, attempts: Number(r.attempts), lastError: r.last_error }));
  }

  // -- the sending half: requests and replies ------------------------------------------------

  /**
   * Record a wait and the request that answers it, to be sent on the next pass. Idempotent by id: a
   * repeat returns the wait as it stands and stores nothing.
   */
  request(req: RelayRequest): WaitRecord {
    const now = this.now();
    const max = this.opts.maxWaitMs ?? BROKER_WAIT_MAX_MS;
    return this.sql.transaction(() => {
      // A repeat is answered with the wait as it stands, whatever the clock says now.
      const existing = this.waitRow(req.id);
      if (!existing) {
        if (!Number.isInteger(req.deadline) || req.deadline <= now) throw new Error('relay: a request’s deadline is in the future');
        if (req.deadline > now + max) throw new Error(`relay: a request waits at most ${max} ms`);
        this.sql.run(
          `INSERT INTO broker_waits (request_id, tenant_id, scope_id, to_app, resume, deadline, state) VALUES (?, ?, ?, ?, ?, ?, 'waiting')`,
          req.id,
          req.tenantId,
          req.scopeId,
          req.to,
          JSON.stringify(req.resume),
          req.deadline,
        );
        this.insertOutgoing({ ...req, kind: 'request', requestId: null }, now);
      }
      return this.waitOf(req.id)!;
    });
  }

  /** Send a reply to a request this app received. Idempotent by id. */
  reply(rep: RelayReply): void {
    this.sql.transaction(() => this.insertOutgoing({ ...rep, kind: 'reply', deadline: null }, this.now()));
  }

  private insertOutgoing(
    m: { id: string; kind: 'request' | 'reply'; tenantId: string; scopeId: string; to: string; type: string; body: unknown; requestId: string | null; deadline: number | null },
    now: number,
  ): void {
    this.sql.run(
      `INSERT OR IGNORE INTO broker_relay_outgoing
         (id, kind, tenant_id, scope_id, to_app, type, body, committed_at, request_id, deadline, state, next_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'due', ?, ?)`,
      m.id,
      m.kind,
      m.tenantId,
      m.scopeId,
      m.to,
      m.type,
      // A subject already erased in the sending scope is kept out of what it sends (#3484).
      JSON.stringify(screenRelayBody(this.sql, m.tenantId, m.scopeId, m.body ?? null)),
      new Date(now).toISOString(),
      m.requestId,
      m.deadline,
      now,
      now,
    );
  }

  /** A request's wait, or null. */
  waitOf(requestId: string): WaitRecord | null {
    const r = this.waitRow(requestId);
    if (!r) return null;
    return {
      requestId: r.request_id,
      tenantId: r.tenant_id,
      scopeId: r.scope_id,
      toApp: r.to_app,
      target: JSON.parse(r.resume) as ResumeTarget,
      deadline: Number(r.deadline),
      state: r.state,
      reason: r.reason,
      replyId: r.reply_id,
      resumedAt: r.resumed_at === null ? null : Number(r.resumed_at),
    };
  }

  private waitRow(requestId: string): WaitRow | undefined {
    return this.sql.all<WaitRow>('SELECT * FROM broker_waits WHERE request_id = ?', requestId)[0];
  }

  /** The state of a request or reply this broker originated. */
  outgoingState(id: string): string | null {
    return this.sql.all<{ state: string }>('SELECT state FROM broker_relay_outgoing WHERE id = ?', id)[0]?.state ?? null;
  }

  // -- the receiving half --------------------------------------------------------------------

  /**
   * Take a message another app's broker relayed here: once per (calling app, id), and every repeat
   * answered as the first was. A reply is paired here, against the clock now; an event is handed to
   * this broker's store under its import subscription in the same write (K-74's receiver's half); a
   * request is delivered to the scope by the next pass. Synchronous, in one storage transaction.
   */
  accept(envelope: RelayEnvelope): RelayAnswer {
    return this.sql.transaction(() => {
      const now = this.now();
      const { caller, message } = envelope;
      const prior = this.sql.all<{ refusal: string | null }>(
        'SELECT refusal FROM broker_relay_inbox WHERE caller_app = ? AND id = ?',
        caller.app,
        message.id,
      )[0];
      if (prior) {
        return prior.refusal
          ? refused(prior.refusal as RelayRefusal, REFUSAL_TEXT[prior.refusal as RelayRefusal])
          : { outcome: 'accepted', duplicate: true };
      }
      const refusal = message.kind === 'reply' ? this.pair(envelope, now) : null;
      // Settled on arrival: a reply is paired, an event is the store's from here.
      const settled = message.kind !== 'request';
      this.sql.run(
        `INSERT INTO broker_relay_inbox (caller_app, id, kind, envelope_body, received_at, next_at, refusal, settled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        caller.app,
        message.id,
        message.kind,
        // A subject erased in the receiving scope before this arrived is kept out of a request (#3484).
        // An event is not screened: only a `none`-classified row crosses, which the spine never redacts.
        JSON.stringify(
          message.kind === 'event'
            ? envelope
            : { ...envelope, message: { ...message, body: screenRelayBody(this.sql, envelope.tenantId, envelope.target.scopeId, message.body) } },
        ),
        now,
        settled ? null : now,
        refusal,
        settled ? now : null,
      );
      if (message.kind === 'event') this.handOver(envelope, now);
      if (refusal) {
        // Logged and kept, never applied (K-62). The line names the message, never its body.
        this.log({ event: 'reply-refused', reason: refusal, replyId: message.id, requestId: message.requestId, from: caller.app, tenantId: envelope.tenantId });
        return refused(refusal, REFUSAL_TEXT[refusal]);
      }
      return { outcome: 'accepted', duplicate: false };
    });
  }

  /** Pair a reply with its wait: the reason it is refused, or null when it answered the wait. */
  private pair(envelope: RelayEnvelope, now: number): RelayRefusal | null {
    const { caller, message } = envelope;
    const wait = this.waitRow(message.requestId!);
    if (!wait || wait.tenant_id !== envelope.tenantId) return 'unknown-request';
    if (wait.to_app !== caller.app) return 'wrong-app';
    if (wait.state === 'answered') return 'already-answered';
    if (wait.state === 'expired') return 'late';
    if (now >= Number(wait.deadline)) {
      // The clock decides, not the pass: a reply at the deadline is late though no pass has run.
      this.expire(wait.request_id, 'deadline', now);
      return 'late';
    }
    const body = screenRelayBody(this.sql, wait.tenant_id, wait.scope_id, message.body ?? null);
    const reply = JSON.stringify({ id: message.id, type: message.type, body, from: caller });
    this.sql.run(
      `UPDATE broker_waits SET state = 'answered', reply_id = ?, reply_body = ?, settled_at = ?, resume_next_at = ?
        WHERE request_id = ? AND state = 'waiting'`,
      message.id,
      reply,
      now,
      now,
      wait.request_id,
    );
    return null;
  }

  /** Move a wait from `waiting` to `expired`. One conditional write, so it never overtakes a reply. */
  private expire(requestId: string, reason: 'deadline' | 'no-broker' | 'refused', now: number): boolean {
    const before = this.waitRow(requestId);
    if (before?.state !== 'waiting') return false;
    this.sql.run(
      `UPDATE broker_waits SET state = 'expired', reason = ?, settled_at = ?, resume_next_at = ? WHERE request_id = ? AND state = 'waiting'`,
      reason,
      now,
      now,
      requestId,
    );
    this.log({ event: 'request-expired', reason, requestId, tenantId: before.tenant_id, to: before.to_app });
    return true;
  }

  // -- the pass ------------------------------------------------------------------------------

  /**
   * One pass: expire what is past its deadline, send what is due, deliver what arrived to the scope,
   * and hand each settled wait to its resume target. Every item is leased before its await (its next
   * attempt moved out by the first retry step), so a pass that overlaps another does not repeat it.
   */
  async pass(limit = RELAY_PASS_BATCH): Promise<RelayPass> {
    const out: RelayPass = { sent: 0, delivered: 0, expired: 0, resumed: 0, failed: 0, nextAt: null };
    const now = this.now();
    out.expired = this.sql.transaction(() =>
      this.sql
        .all<{ request_id: string }>(
          "SELECT request_id FROM broker_waits WHERE state = 'waiting' AND deadline <= ? ORDER BY deadline LIMIT ?",
          now,
          limit,
        )
        .filter((w) => this.expire(w.request_id, 'deadline', now)).length,
    );
    await this.sendDue(limit, out);
    await this.deliverInbound(limit, out);
    await this.resumeSettled(limit, out);
    this.prune(this.now());
    out.nextAt = this.nextWakeAt();
    return out;
  }

  private lease<T extends { attempts: number }>(table: string, keySql: string, keys: unknown[], row: T): void {
    this.sql.run(`UPDATE ${table} SET next_at = ? WHERE ${keySql}`, this.now() + retryAfter(this.retryMs, row.attempts + 1), ...keys);
  }

  private async sendDue(limit: number, out: RelayPass): Promise<void> {
    const rows = this.sql.transaction(() => {
      const due = this.sql.all<OutgoingRow>(
        `SELECT id, kind, tenant_id, scope_id, to_app, type, body, committed_at, request_id, deadline, attempts
           FROM broker_relay_outgoing WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, id LIMIT ?`,
        this.now(),
        limit,
      );
      for (const r of due) this.lease('broker_relay_outgoing', 'id = ?', [r.id], r);
      return due;
    });
    for (const r of rows) {
      // A request whose wait is over is not sent: nobody would take its answer. Judged by the clock
      // now, since an earlier send in this pass may have taken it past its deadline.
      if (r.kind === 'request') {
        const over = this.sql.transaction(() => {
          const wait = this.waitRow(r.id);
          if (wait?.state === 'waiting' && this.now() >= Number(wait.deadline)) this.expire(r.id, 'deadline', this.now());
          if (this.waitRow(r.id)?.state === 'waiting') return false;
          this.settleOutgoing(r.id, 'abandoned');
          return true;
        });
        if (over) continue;
      }
      // The body as it stands now, and screened: an erasure may have landed during an earlier send.
      const current = this.sql.all<{ body: string }>('SELECT body FROM broker_relay_outgoing WHERE id = ?', r.id)[0];
      if (!current) continue;
      const message: RelayMessage = {
        id: r.id,
        kind: r.kind,
        scopeId: r.scope_id as RelayMessage['scopeId'],
        type: r.type,
        body: screenRelayBody(this.sql, r.tenant_id, r.scope_id, JSON.parse(current.body) as unknown),
        committedAt: r.committed_at,
        ...(r.request_id ? { requestId: r.request_id } : {}),
        ...(r.deadline !== null ? { deadline: Number(r.deadline) } : {}),
      };
      try {
        const answer = await this.opts.router.forward(r.tenant_id, { to: r.to_app, message });
        this.sql.transaction(() => {
          this.settleOutgoing(r.id, answer.outcome === 'refused' ? 'refused' : answer.outcome, answer.outcome === 'refused' ? answer.reason : null);
          // A request nobody can carry or take is over now, not at its deadline.
          if (r.kind === 'request' && answer.outcome !== 'accepted') this.expire(r.id, answer.outcome, this.now());
        });
        out.sent += 1;
      } catch (err) {
        this.retryLater('broker_relay_outgoing', 'id = ?', [r.id], r.attempts, err, r.tenant_id, r.scope_id);
        out.failed += 1;
      }
    }
  }

  private settleOutgoing(id: string, state: string, error: string | null = null): void {
    this.sql.run(
      'UPDATE broker_relay_outgoing SET state = ?, next_at = NULL, last_error = ?, settled_at = ? WHERE id = ?',
      state,
      error,
      this.now(),
      id,
    );
  }

  private retryLater(table: string, keySql: string, keys: unknown[], attempts: number, err: unknown, tenantId: string, scopeId: string): void {
    const error = screenRelayError(this.sql, tenantId, scopeId, err instanceof Error ? err.message : String(err)).slice(0, 500);
    this.sql.run(
      `UPDATE ${table} SET attempts = ?, next_at = ?, last_error = ? WHERE ${keySql}`,
      attempts + 1,
      this.now() + retryAfter(this.retryMs, attempts + 1),
      error,
      ...keys,
    );
  }

  private async deliverInbound(limit: number, out: RelayPass): Promise<void> {
    const rows = this.sql.transaction(() => {
      const due = this.sql.all<InboxRow>(
        `SELECT caller_app, id, kind, envelope_body, attempts FROM broker_relay_inbox
          WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, id LIMIT ?`,
        this.now(),
        limit,
      );
      for (const r of due) {
        if (r.kind === 'event') {
          // The handover step (K-74's receiver's half): an event an earlier broker kept in its inbox,
          // to deliver on the relay's schedule, goes to the store under its import subscription now,
          // and the inbox row settles, keeping only the repeat it is there to recognise.
          this.handOver(JSON.parse(r.envelope_body) as RelayEnvelope, this.now());
          this.sql.run(
            'UPDATE broker_relay_inbox SET next_at = NULL, last_error = NULL, settled_at = ? WHERE caller_app = ? AND id = ?',
            this.now(),
            r.caller_app,
            r.id,
          );
        } else {
          this.lease('broker_relay_inbox', 'caller_app = ? AND id = ?', [r.caller_app, r.id], r);
        }
      }
      return due.filter((r) => r.kind !== 'event');
    });
    for (const r of rows) {
      // The envelope as it stands now, and its request screened: an erasure may have landed during an
      // earlier delivery in this pass.
      const current = this.sql.all<{ envelope_body: string }>(
        'SELECT envelope_body FROM broker_relay_inbox WHERE caller_app = ? AND id = ?',
        r.caller_app,
        r.id,
      )[0];
      if (!current) continue;
      const stored = JSON.parse(current.envelope_body) as RelayEnvelope;
      // Only a request is delivered from here: an event went to the store (`handOver`).
      const envelope: RelayEnvelope = {
        ...stored,
        message: { ...stored.message, body: screenRelayBody(this.sql, stored.tenantId, stored.target.scopeId, stored.message.body) },
      };
      try {
        await this.opts.local.deliver(envelope);
        this.sql.run(
          'UPDATE broker_relay_inbox SET next_at = NULL, last_error = NULL, settled_at = ? WHERE caller_app = ? AND id = ?',
          this.now(),
          r.caller_app,
          r.id,
        );
        out.delivered += 1;
      } catch (err) {
        this.retryLater('broker_relay_inbox', 'caller_app = ? AND id = ?', [r.caller_app, r.id], r.attempts, err, stored.tenantId, stored.target.scopeId);
        out.failed += 1;
      }
    }
  }

  private async resumeSettled(limit: number, out: RelayPass): Promise<void> {
    const rows = this.sql.transaction(() => {
      const due = this.sql.all<WaitRow>(
        `SELECT * FROM broker_waits WHERE resume_next_at IS NOT NULL AND resume_next_at <= ? AND resumed_at IS NULL
          ORDER BY resume_next_at LIMIT ?`,
        this.now(),
        limit,
      );
      for (const w of due) {
        this.sql.run(
          'UPDATE broker_waits SET resume_next_at = ? WHERE request_id = ?',
          this.now() + retryAfter(this.retryMs, w.resume_attempts + 1),
          w.request_id,
        );
      }
      return due;
    });
    for (const leased of rows) {
      // The wait as it stands now: an erasure may have rewritten its reply during an earlier resume.
      const w = this.waitRow(leased.request_id);
      if (!w || w.resumed_at !== null) continue;
      const result: ResumeResult =
        w.state === 'answered'
          ? { outcome: 'answered', reply: JSON.parse(w.reply_body!) as Extract<ResumeResult, { outcome: 'answered' }>['reply'] }
          : { outcome: 'expired', reason: (w.reason ?? 'deadline') as Extract<ResumeResult, { outcome: 'expired' }>['reason'] };
      try {
        await this.opts.resume.resume({
          tenantId: w.tenant_id,
          scopeId: w.scope_id,
          requestId: w.request_id,
          target: JSON.parse(w.resume) as ResumeTarget,
          result,
        });
        this.sql.run(
          'UPDATE broker_waits SET resumed_at = ?, resume_next_at = NULL, resume_error = NULL WHERE request_id = ?',
          this.now(),
          w.request_id,
        );
        out.resumed += 1;
      } catch (err) {
        const error = screenRelayError(this.sql, w.tenant_id, w.scope_id, err instanceof Error ? err.message : String(err)).slice(0, 500);
        this.sql.run(
          'UPDATE broker_waits SET resume_attempts = ?, resume_next_at = ?, resume_error = ? WHERE request_id = ?',
          w.resume_attempts + 1,
          this.now() + retryAfter(this.retryMs, w.resume_attempts + 1),
          error,
          w.request_id,
        );
        out.failed += 1;
      }
    }
  }

  /**
   * Epoch ms the relay next has work: a send, a delivery or a resume due, a deadline, or a settled
   * row whose retention runs out. Null when it holds nothing.
   */
  nextWakeAt(): number | null {
    const keep = this.opts.retentionMs ?? RELAY_RETENTION_MS;
    const one = (sql: string): number | null => {
      const v = this.sql.all<{ at: number | null }>(sql)[0]?.at;
      return v === null || v === undefined ? null : Number(v);
    };
    const settled = (sql: string): number | null => {
      const at = one(sql);
      return at === null ? null : at + keep;
    };
    const times = [
      // Each with its partial index's own predicate, so the read is a seek, not a scan of history.
      one('SELECT MIN(next_at) AS at FROM broker_relay_outgoing WHERE next_at IS NOT NULL'),
      one('SELECT MIN(next_at) AS at FROM broker_relay_inbox WHERE next_at IS NOT NULL'),
      one("SELECT MIN(deadline) AS at FROM broker_waits WHERE state = 'waiting'"),
      one('SELECT MIN(resume_next_at) AS at FROM broker_waits WHERE resume_next_at IS NOT NULL AND resumed_at IS NULL'),
      settled('SELECT MIN(settled_at) AS at FROM broker_relay_outgoing WHERE next_at IS NULL'),
      settled('SELECT MIN(settled_at) AS at FROM broker_relay_inbox WHERE next_at IS NULL'),
      settled('SELECT MIN(resumed_at) AS at FROM broker_waits WHERE resumed_at IS NOT NULL'),
      // Only an event whose every hop is settled, counted from its last settlement: one still owed is
      // the store's to retry, and a wake for a row the prune keeps would fire again.
      ((at) => (at === null ? null : at + keep))(this.hopsSettledAt()),
    ].filter((t): t is number => t !== null);
    return times.length ? Math.min(...times) : null;
  }

  /**
   * The earliest an event whose every hop is settled settled (its last hop's time), or null. Read from
   * the oldest settled hop up: the first such event's time bounds the answer, since an event whose
   * earliest settled hop is later than that cannot have settled before it. So the read is the hops
   * kept behind an owed one and those settled inside that window, never the day of history after it.
   */
  private hopsSettledAt(): number | null {
    const first = this.sql.all<{ at: number }>(
      `SELECT ${EVENT_SETTLED_AT} AS at FROM broker_relay_hops h WHERE ${SETTLED_HOP} ORDER BY h.updated_at LIMIT 1`,
    )[0];
    if (!first) return null;
    const row = this.sql.all<{ at: number | null }>(
      `SELECT MIN(${EVENT_SETTLED_AT}) AS at FROM broker_relay_hops h WHERE ${SETTLED_HOP} AND h.updated_at <= ?`,
      first.at,
    )[0];
    return Number(row?.at ?? first.at);
  }

  /**
   * Drop what is settled and older than the retention: the window a repeat is recognised in. An
   * event's hops go once every hop is settled. A wait goes once its outcome was handed over.
   */
  prune(now: number): void {
    const before = now - (this.opts.retentionMs ?? RELAY_RETENTION_MS);
    this.sql.run('DELETE FROM broker_relay_outgoing WHERE next_at IS NULL AND settled_at <= ?', before);
    this.sql.run('DELETE FROM broker_relay_inbox WHERE next_at IS NULL AND settled_at <= ?', before);
    this.sql.run('DELETE FROM broker_waits WHERE resumed_at IS NOT NULL AND resumed_at <= ?', before);
    // An event's hops go once every one is settled and none since `before`.
    this.sql.run(
      `DELETE FROM broker_relay_hops WHERE message_id IN (
         SELECT h.message_id FROM broker_relay_hops h
          WHERE h.state != 'owed' AND h.updated_at <= ?
            AND NOT EXISTS (SELECT 1 FROM broker_relay_hops o WHERE o.message_id = h.message_id AND (o.state = 'owed' OR o.updated_at > ?)))`,
      before,
      before,
    );
  }
}

// -- the producer's export read, for one event --------------------------------------------------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The greatest id below `id` in ULID order, or null when there is none. An exclusive `after` read
 * from it starts at `id` itself, which is how a single event is read through #1705's export read.
 */
export function idJustBefore(id: string): string | null {
  const chars = id.toUpperCase().split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    const at = CROCKFORD.indexOf(chars[i]!);
    if (at < 0) throw new Error(`idJustBefore: '${id}' is not a ULID`);
    if (at > 0) {
      chars[i] = CROCKFORD[at - 1]!;
      return chars.join('');
    }
    chars[i] = CROCKFORD[CROCKFORD.length - 1]!;
  }
  return null;
}

/**
 * `RelayExports.exportOne` over a host's export read (`readExportedEvents`, #1705): the same read,
 * for one row and one consumer, at the row's own version (the consumer's door judges the version
 * it takes). A read that answers some other row is refused rather than relayed.
 */
export function exportOneVia(
  read: (input: {
    tenantId: string;
    scopeId: string;
    consumer: string;
    after: string | null;
    wants: { type: string; schemaVersion: number }[];
    due: string[] | null;
    offered?: OfferedMember[];
  }) => Promise<{
    events: readonly ExportedEvent[];
    withheld: readonly WithheldEvent[];
    unexported: readonly unknown[];
    paused: { missing: readonly string[] } | null;
  }>,
): RelayExports['exportOne'] {
  return async ({ tenantId, scopeId, consumer, message, due, offered }) => {
    const row = JSON.parse(message.body) as { schema_version?: unknown };
    const schemaVersion = Number(row.schema_version);
    if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
      // The decode the export read would fail on, named the way it names it.
      return { outcome: 'withheld', withheld: withheldOf(message, 'undecodable') };
    }
    const batch = await read({ tenantId, scopeId, consumer, after: idJustBefore(message.id), wants: [{ type: message.type, schemaVersion }], due: due ? [...due] : null, ...(offered && offered.length > 0 ? { offered: [...offered] } : {}) });
    if (batch.paused) return { outcome: 'paused', missing: batch.paused.missing };
    if (batch.unexported.length > 0) return { outcome: 'unexported' };
    const event = batch.events.find((e) => e.id === message.id);
    if (event) return { outcome: 'released', event };
    const withheld = batch.withheld.find((w) => w.id === message.id);
    if (withheld) return { outcome: 'withheld', withheld };
    throw new Error(`relay: the export read did not answer for event ${message.id}`);
  };
}

function withheldOf(message: BrokerMessage, reason: WithheldEvent['reason']): WithheldEvent {
  const row = JSON.parse(message.body) as Record<string, unknown>;
  return {
    id: message.id as WithheldEvent['id'],
    type: message.type,
    schemaVersion: Number.isInteger(row.schema_version) ? Number(row.schema_version) : 0,
    occurredAt: message.committedAt,
    entity: { entityType: String(row.entity_type ?? 'unknown') || 'unknown', entityId: String(row.entity_id ?? 'unknown') || 'unknown' },
    reason,
  };
}
