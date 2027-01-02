/**
 * D-90 (§5): one tenant's app, read for what would still need the drain to run its queued peer calls
 * (`peer-invoke`), before its drain is retired (`DELIVERY_DRAIN_RETIRED`) and while it is.
 *
 * A call its broker holds needs nothing else: the broker retries it until it settles. So each pending call
 * in a scope's journal is looked for in the app's broker (its queue, then its dead letters), and one that is
 * not there is named with why the drain is what would run it:
 *
 * - `handed-back`: the broker's live receiver has it, which asks the drain for it: a call from before the
 *   scope was told its peer calls are the broker's, or one the platform declined to deliver;
 * - `dead-letter`: the broker gave up on it. Resend it there;
 * - `not-at-broker`: the broker holds no delivery of it: never handed over, handed back already, or lost. Once it
 *   is older than the drain's hold, the scope's drain object takes it by name (`takePeerCalls`), if it has not already;
 * - `undecodable`: the row does not read as a call; only a drain refuses such a row. It is not held;
 * - `not-the-brokers`: the scope's calls are not its broker's at all (`owner` says why).
 *
 * A call younger than {@link YOUNG_CALL_MS} that the broker has not got yet is on its way, and is counted
 * `young` instead. The journal is read first and a call not found is asked for again, so one that settled
 * between the two reads is not named.
 *
 * Bounded and read-only: at most `READINESS_SCOPES_MAX` scopes, {@link PAGES} journal pages each, two reads
 * of each broker list, and {@link ASKED_AGAIN} calls asked for again per scope. What a bound or a failed read
 * left out is in `gaps`, and then `ready` is false. Ids, times and counts only, never a call's input or the
 * app it goes to.
 */
import {
  isUndecodablePlatformRequest,
  deadLetterView,
  PEER_INVOKE_KIND,
  peerProcessFollow,
  PRODUCTION_ENVIRONMENT,
  queueView,
  type PlatformActorId,
  type PlatformRequestEntry,
  type PlatformRequestId,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { isPrimaryScope, LIVE_RECEIVER, PEER_RECEIVER, type HostAdmin } from '@substrat-run/kernel';
import { READINESS_SCOPES_DEFAULT, READINESS_SCOPES_MAX, ReadinessNotFound, type ReadinessQuery } from './delivery-readiness-read.js';

export const YOUNG_CALL_MS = 60_000;
const PAGES = 4;
const ASKED_AGAIN = 50;
/** The most a broker's list answers in one read (`BROKER_QUEUE_MAX`, `BROKER_DEAD_LETTERS_MAX`). */
const LIST_MAX = 200;

export type PeerCallNeed = 'handed-back' | 'dead-letter' | 'not-at-broker' | 'undecodable' | 'not-the-brokers';

/**
 * Whose a scope's queued peer calls are. `broker`: its broker's. The rest are the drain's: `not-named`, the
 * switch gives them to no broker; `version-not-proven`, the version it runs is not recorded as handing its
 * work over; `not-an-install`, a copy no environment names, whose calls are settled and never delivered.
 */
export type PeerCallOwner = 'broker' | 'not-named' | 'version-not-proven' | 'not-an-install';

export interface PeerRetirementScope {
  scopeId: string;
  owner: PeerCallOwner;
  /** The named environment the scope is, whose own broker has its calls; null for an install and a copy. */
  environment: string | null;
  /** The version it runs is recorded as one whose broker sees a call to its end: without that the drain keeps its backstop. */
  brokerFinishes: boolean;
  /** And as one whose scopes hand the calls they hold to the broker as they go live: until every version in use is, the drain keeps a way for those. */
  handsOver: boolean;
  /** The drain runs none of this scope's peer calls now. */
  retired: boolean;
  /** Pending peer calls read, and of them those the broker holds and those on their way to it. */
  pending: number;
  atBroker: number;
  young: number;
  needs: { id: string | null; why: PeerCallNeed; requestedAt: string | null; attempts: number | null; followsProcess: boolean }[];
}

export interface PeerRetirement {
  tenantId: string;
  app: string;
  /** Every install's and named environment's calls are its broker's to the end, every pending one was accounted for, and none needs the drain. */
  ready: boolean;
  /** The pending calls that would still need the drain, by why, over the scopes read. */
  needs: Record<PeerCallNeed, number>;
  scopes: PeerRetirementScope[];
  gaps: string[];
}

interface PeerRetirementClient {
  listPlatformRequestPage(t: TenantId, s: ScopeId, after: string | null): Promise<{ requests: PlatformRequestEntry[]; next: string | null }>;
  getPendingPlatformRequest(t: TenantId, s: ScopeId, id: PlatformRequestId): Promise<PlatformRequestEntry | null>;
  brokerQueue(t: TenantId, q: { receiver: string; limit: number }, content: boolean, environment?: string): Promise<unknown>;
  brokerDeadLetters(t: TenantId, q: { receiver: string; limit: number }, content: boolean, environment?: string): Promise<unknown>;
}

export interface PeerRetirementDeps {
  admin: Pick<HostAdmin, 'listScopes'>;
  actor: PlatformActorId;
  now: number;
  /** The scope's delivery as the drain decides it (`effectiveDeliveryOfScope`), never a second rule. */
  deliveryOf(scope: Scope): Promise<{ mode: 'off' | 'live'; peer?: true; peerRetired?: true }>;
  /** The named environment the scope is (`namedEnvironmentOf`), or null. */
  environmentOf(scope: Scope): Promise<string | null>;
  /** Whether the version the scope runs is recorded as seeing its peer calls to their end (`platformBrokerPeerFinish`). */
  finishesOf(scope: Scope): Promise<boolean>;
  /** Whether it is recorded as handing over the calls it holds as it goes live (`platformBrokerPeerHandOver`). */
  handsOverOf(scope: Scope): Promise<boolean>;
  clientFor(scope: Scope): Promise<PeerRetirementClient | undefined>;
}

/**
 * The queued peer calls an app's broker still owes a delivery, by id: its own, and those its live receiver
 * asks the drain for by name. A dead letter is not one, nor is a call past a full list, which is taken
 * as not held: run twice, it has one effect. Empty where the deployment runs no broker. `environment`: whose
 * broker, or null for production's.
 */
export async function peerCallsAtBroker(client: Pick<PeerRetirementClient, 'brokerQueue'>, t: TenantId, environment: string | null): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const receiver of [PEER_RECEIVER, LIVE_RECEIVER]) {
    const queued = await client.brokerQueue(t, { receiver, limit: LIST_MAX }, false, ...(environment === null ? [] : [environment]));
    if (queued !== null) for (const d of queueView(queued, false, environment ?? PRODUCTION_ENVIRONMENT).deliveries) ids.add(d.messageId);
  }
  return ids;
}

/** The ids each of the broker's lists holds, for one tenant, app and environment: production's is one for all its installs. */
async function brokerHoldings(client: PeerRetirementClient, t: TenantId, environment: string | null, gaps: string[]) {
  const at = environment === null ? [] : [environment];
  const view = environment ?? PRODUCTION_ENVIRONMENT;
  const lists = { peer: new Set<string>(), live: new Set<string>(), dead: new Set<string>() };
  for (const receiver of [PEER_RECEIVER, LIVE_RECEIVER]) {
    const queued = await client.brokerQueue(t, { receiver, limit: LIST_MAX }, false, ...at);
    const dead = await client.brokerDeadLetters(t, { receiver, limit: LIST_MAX }, false, ...at);
    if (queued === null || dead === null) throw new Error('this deployment runs no delivery broker');
    const { deliveries } = queueView(queued, false, view);
    const { entries } = deadLetterView(dead, false, view);
    if (deliveries.length >= LIST_MAX || entries.length >= LIST_MAX) gaps.push(`the broker's ${receiver} list is longer than one read: a call named not-at-broker may be there`);
    for (const d of deliveries) lists[receiver === PEER_RECEIVER ? 'peer' : 'live'].add(d.messageId);
    for (const d of entries) lists.dead.add(d.messageId);
  }
  return lists;
}

export async function readPeerRetirement(deps: PeerRetirementDeps, q: ReadinessQuery): Promise<PeerRetirement> {
  const gaps: string[] = [];
  // A suspended scope's calls wait for it, so they are read too.
  const listed = (await deps.admin.listScopes(deps.actor, { tenantId: q.tenantId, vertical: q.app }))
    .filter((s) => s.tenantId === q.tenantId && s.vertical === q.app && (s.status === 'active' || s.status === 'suspended'))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const named = q.scopeIds ? new Set<string>(q.scopeIds) : null;
  const unknown = [...(named ?? [])].find((id) => !listed.some((s) => s.id === id));
  if (unknown) throw new ReadinessNotFound(`scope ${unknown} is not an active or suspended scope of ${q.app} in tenant ${q.tenantId}`);
  const limit = Math.min(Math.max(1, q.limit ?? READINESS_SCOPES_DEFAULT), READINESS_SCOPES_MAX);
  const read = named ? listed.filter((s) => named.has(s.id)) : listed.slice(0, limit);
  if (read.length < listed.length) gaps.push(`read ${read.length} of ${listed.length} active or suspended scopes`);
  if (listed.length === 0) gaps.push('no active or suspended scope of this app in this tenant');

  const needs: PeerRetirement['needs'] = { 'handed-back': 0, 'dead-letter': 0, 'not-at-broker': 0, undecodable: 0, 'not-the-brokers': 0 };
  const scopes: PeerRetirementScope[] = [];
  let installsOwned = true;
  for (const scope of read) {
    const delivery = await deps.deliveryOf(scope);
    const environment = isPrimaryScope(scope) ? null : await deps.environmentOf(scope);
    const owner: PeerCallOwner = !isPrimaryScope(scope) && environment === null ? 'not-an-install' : delivery.mode !== 'live' ? 'version-not-proven' : delivery.peer ? 'broker' : 'not-named';
    const brokerFinishes = owner === 'broker' && (await deps.finishesOf(scope));
    if (!brokerFinishes && owner !== 'not-an-install') installsOwned = false;
    const row: PeerRetirementScope = { scopeId: scope.id, owner, environment, brokerFinishes, handsOver: owner === 'broker' && (await deps.handsOverOf(scope)), retired: delivery.peerRetired === true, pending: 0, atBroker: 0, young: 0, needs: [] };
    scopes.push(row);
    try {
      const client = await deps.clientFor(scope);
      if (!client) throw new Error('no deployment serves this scope');
      const calls: PlatformRequestEntry[] = [];
      let after: string | null = null;
      for (let page = 0; ; page++) {
        const got = await client.listPlatformRequestPage(scope.tenantId, scope.id, after);
        calls.push(...got.requests.filter((r) => r.kind === PEER_INVOKE_KIND));
        if (got.next === null || got.requests.length === 0) break;
        if (page + 1 === PAGES) {
          gaps.push(`scope ${scope.id}: pending requests past ${PAGES} pages were not read`);
          break;
        }
        after = got.next;
      }
      row.pending = calls.length;
      // Asked only after the journal, and only where a call is pending: a call handed over in between is found.
      const held = owner === 'broker' && calls.length > 0 ? await brokerHoldings(client, scope.tenantId, environment, gaps) : null;
      let again = 0;
      for (const call of calls) {
        const undecodable = isUndecodablePlatformRequest(call) || call.decodeError !== undefined;
        let why: PeerCallNeed;
        if (undecodable) why = 'undecodable';
        else if (!held) why = 'not-the-brokers';
        else if (held.peer.has(call.id)) {
          row.atBroker++;
          continue;
        } else if (held.live.has(call.id)) why = 'handed-back';
        else if (held.dead.has(call.id)) why = 'dead-letter';
        else if (deps.now - Date.parse(call.requestedAt) < YOUNG_CALL_MS) {
          row.young++;
          continue;
        } else {
          why = 'not-at-broker';
          if (again === ASKED_AGAIN) gaps.push(`scope ${scope.id}: more than ${ASKED_AGAIN} calls are not at the broker; the rest may have settled since`);
          if (again++ < ASKED_AGAIN && (await client.getPendingPlatformRequest(scope.tenantId, scope.id, call.id)) === null) {
            row.pending--;
            continue;
          }
        }
        needs[why]++;
        row.needs.push({
          id: call.id, why, requestedAt: call.requestedAt, attempts: typeof call.attempts === 'number' ? call.attempts : null,
          followsProcess: !undecodable && peerProcessFollow.safeParse(call.result).success,
        });
      }
    } catch (e) {
      gaps.push(`scope ${scope.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const ready = installsOwned && gaps.length === 0 && scopes.every((s) => s.owner === 'not-an-install' || s.needs.length === 0);
  return { tenantId: q.tenantId, app: q.app, ready, needs, scopes, gaps: [...new Set(gaps)] };
}
